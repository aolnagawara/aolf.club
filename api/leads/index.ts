import {
  TransferLeadsRequestSchema,
  type UpdateLeadResponse,
  type TransferLeadsResponse
} from '../../shared/contracts/appContracts.js';
import { notifyTransferSummaries } from '../_lib/leads/transferMail.js';
import type { ApiRequest, ApiResponse } from '../_lib/http/responses.js';
import { sendApiError } from '../_lib/http/errors.js';
import { firstQueryValue, methodNotAllowed } from '../_lib/http/request.js';
import { DUPLICATE_LEAD_MOBILE_MESSAGE } from '../../shared/contracts/appContracts.js';
import {
  LeadImportError,
  readImportLeadsRequest
} from '../../shared/contracts/leadImport.js';

async function loadSessionUser(req: ApiRequest) {
  const { readSessionUser } = await import('../_lib/auth/session.js');
  return readSessionUser(req);
}

async function loadDataStore() {
  const { getApiDataStore } = await import('../_lib/storage/dataStore.js');
  return getApiDataStore();
}

function requestBody(req: ApiRequest): Record<string, unknown> {
  return typeof req.body === 'object' && req.body && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};
}

function contextFor(req: ApiRequest, action: string) {
  if (action === 'transfer') {
    return {
      route: 'POST /api/leads?action=transfer',
      action: 'transfer_leads',
      startedAt: Date.now(),
      messages: {
        validation:
          'Invalid transfer details. Select up to 100 records and a volunteer.',
        timeout: 'Unable to finish the transfer. Refresh before retrying.',
        upstream: 'Unable to finish the transfer. Refresh before retrying.',
        upstreamPermission:
          'Unable to transfer records. Please contact an admin.',
        internal: 'Unable to transfer records.'
      }
    };
  }
  if (action === 'import') {
    return {
      route: 'POST /api/leads?action=import',
      action: 'import_leads',
      startedAt: Date.now(),
      messages: {
        validation: 'Check the Google Sheet link and try again.',
        timeout: 'Unable to import leads right now. Please try again.',
        upstream: 'Unable to import leads right now. Please try again.',
        upstreamPermission:
          'Unable to import leads. Please contact an admin if this continues.',
        internal: 'Unable to import leads.'
      }
    };
  }

  if (action === 'assign') {
    return {
      route: 'POST /api/leads?action=assign',
      action: 'assign_members',
      startedAt: Date.now(),
      messages: {
        validation: 'Invalid member assignment request.',
        timeout: 'Unable to assign members right now. Please try again.',
        upstream: 'Unable to assign members right now. Please try again.',
        upstreamPermission:
          'Unable to assign members. Please contact an admin if this continues.',
        internal: 'Unable to assign members.'
      }
    };
  }

  if (req.method === 'PUT' || req.method === 'DELETE') {
    return {
      route: String(req.method || 'UNKNOWN') + ' /api/leads?id=:id',
      action: req.method === 'DELETE' ? 'delete_lead' : 'update_lead',
      startedAt: Date.now(),
      messages: {
        validation: 'Invalid lead update payload.',
        timeout: 'Unable to save your changes right now. Please try again.',
        upstream: 'Unable to save your changes right now. Please try again.',
        upstreamPermission:
          'Unable to save your changes. Please contact an admin if this continues.',
        internal: 'Unable to save lead changes.'
      }
    };
  }

  return {
    route: 'POST /api/leads',
    action: 'create_lead',
    startedAt: Date.now(),
    messages: {
      validation: 'Invalid record details.',
      timeout: 'Unable to save the record right now. Please try again.',
      upstream: 'Unable to save the record right now. Please try again.',
      upstreamPermission:
        'Unable to save the record. Please contact an admin if this continues.',
      internal: 'Unable to save the record.'
    }
  };
}

function sendCommonLeadError(
  res: ApiResponse,
  error: unknown,
  context: ReturnType<typeof contextFor>,
  assignment = false
) {
  if (error instanceof LeadImportError) {
    return sendApiError(res, error, context, {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: error.message,
      retryable: false,
      category: 'validation'
    });
  }

  const message = error instanceof Error ? error.message : '';

  if (message.includes(DUPLICATE_LEAD_MOBILE_MESSAGE)) {
    return sendApiError(res, error, context, {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: DUPLICATE_LEAD_MOBILE_MESSAGE,
      retryable: false,
      category: 'validation'
    });
  }

  if (message.includes('Lead sheet must contain')) {
    return sendApiError(res, error, context, {
      status: 500,
      code: 'INTERNAL_ERROR',
      message:
        'Leads cannot be imported until the sheet has id, mobile, and campaign columns.',
      retryable: false,
      category: 'internal'
    });
  }

  if (message.includes('VOLUNTEER_NOT_ALLOWED')) {
    return sendApiError(res, error, context, {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'The selected volunteer is not in the allowed list.',
      retryable: false,
      category: 'validation'
    });
  }

  if (message.includes('Lead not found.')) {
    return sendApiError(res, error, context, {
      status: 404,
      code: 'NOT_FOUND',
      message: 'Lead not found.',
      retryable: false,
      category: 'not_found'
    });
  }

  if (message.includes('CAMPAIGN_NOT_FOUND')) {
    return sendApiError(res, error, context, {
      status: 404,
      code: 'NOT_FOUND',
      message: 'Campaign not found.',
      retryable: false,
      category: 'not_found'
    });
  }

  if (message.includes('CAMPAIGN_TYPE_MISMATCH')) {
    return sendApiError(res, error, context, {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: assignment
        ? 'Member assignment is only available for Members Seva.'
        : context.action === 'import_leads'
          ? 'Choose a leads month before importing.'
          : reqMismatchMessage(context.action),
      retryable: false,
      category: 'validation'
    });
  }

  return sendApiError(res, error, context);
}

function reqMismatchMessage(action: string): string {
  return action === 'create_lead'
    ? 'Invalid record details.'
    : 'Campaign type does not match the selected campaign.';
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const action = firstQueryValue(req, 'action').trim().toLowerCase();
  const id = firstQueryValue(req, 'id').trim();
  const isAssign = action === 'assign';
  const isImport = action === 'import';
  const isTransfer = action === 'transfer';
  const isMutate = req.method === 'PUT' || req.method === 'DELETE';
  const context = contextFor(req, action);

  if ((isAssign || isImport || isTransfer) && req.method !== 'POST') {
    return methodNotAllowed(res, context, 'POST');
  }
  if (!isAssign && !isImport && !isTransfer && isMutate && !id) {
    return methodNotAllowed(res, context, 'POST, PUT, DELETE');
  }
  if (
    !isAssign &&
    !isImport &&
    !isTransfer &&
    !isMutate &&
    req.method !== 'POST'
  ) {
    return methodNotAllowed(res, context, 'POST, PUT, DELETE');
  }

  try {
    const user = await loadSessionUser(req);
    if (!user) {
      return sendApiError(res, new Error('Authentication required.'), context, {
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
        retryable: false,
        category: 'unauthenticated'
      });
    }

    const store = await loadDataStore();
    if (isImport) {
      const { loadImportSheetRows } =
        await import('../_lib/leads/importSheet.js');
      const request = readImportLeadsRequest(req.body);
      const rows = await loadImportSheetRows(request.sheetUrl);
      const result = await store.importLeadsForAuthorizedUser(user, {
        campaignId: request.campaignId,
        rows
      });
      if (!result.allowed) {
        return sendApiError(res, new Error('Authorization denied.'), context, {
          status: 403,
          code: 'FORBIDDEN',
          message: 'Your account is not authorized to access this application.',
          retryable: false,
          category: 'authorization_denied'
        });
      }
      return res.status(200).json(result.value);
    }

    if (isTransfer) {
      const payload = TransferLeadsRequestSchema.parse(req.body);
      // Authorize before attempting any mutation, including partial batches.
      if (!(await store.isUserAllowed(user)))
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Authorization denied.' }
        });
      const results: TransferLeadsResponse['results'] = [];
      const transfers: NonNullable<UpdateLeadResponse['transfer']>[] = [];
      const transferDeadline = Date.now() + 55_000;
      for (const record of payload.records) {
        try {
          if (Date.now() > transferDeadline)
            throw new Error('Transfer time limit reached.');
          const result = await store.updateLeadForAuthorizedUser(user, {
            ...record,
            assignedVolunteerEmail: payload.assignedVolunteerEmail
          });
          if (!result.allowed) throw new Error('Authorization denied.');
          results.push({
            id: record.id,
            success: true,
            lead: result.value.lead
          });
          if (result.value.transfer) transfers.push(result.value.transfer);
        } catch {
          results.push({
            id: record.id,
            success: false,
            error: 'Unable to transfer this record. Please refresh and retry.'
          });
        }
      }
      const notified = await notifyTransferSummaries(transfers);
      return res.status(200).json({
        success: true,
        results,
        ...(!notified
          ? {
              notificationWarning:
                'Transfers saved, but some notification emails failed after 3 attempts.'
            }
          : {})
      });
    }

    const result = isAssign
      ? await store.assignMembersForAuthorizedUser(user, req.body)
      : req.method === 'DELETE'
        ? await store.deleteLeadForAuthorizedUser(user, {
            ...requestBody(req),
            id
          })
        : req.method === 'PUT'
          ? await store.updateLeadForAuthorizedUser(user, {
              ...requestBody(req),
              id
            })
          : await store.createLeadForAuthorizedUser(user, req.body);

    if (!result.allowed) {
      return sendApiError(res, new Error('Authorization denied.'), context, {
        status: 403,
        code: 'FORBIDDEN',
        message: 'Your account is not authorized to access this application.',
        retryable: false,
        category: 'authorization_denied'
      });
    }
    if (
      req.method === 'PUT' &&
      'transfer' in result.value &&
      result.value.transfer
    ) {
      const notified = await notifyTransferSummaries([
        result.value.transfer as NonNullable<UpdateLeadResponse['transfer']>
      ]);
      if (!notified)
        return res.status(200).json({
          ...result.value,
          notificationWarning:
            'Transfer saved, but some notification emails failed after 3 attempts.'
        });
    }
    return res.status(isAssign || isMutate ? 200 : 201).json(result.value);
  } catch (error) {
    return sendCommonLeadError(res, error, context, isAssign);
  }
}
