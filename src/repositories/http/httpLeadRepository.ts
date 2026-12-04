import {
  TransferLeadsRequestSchema,
  TransferLeadsResponseSchema,
  type TransferLeadsRequest,
  type TransferLeadsResponse
} from '../../../shared/contracts/appContracts';
import type { LeadRepository } from '../contracts';
import {
  AssignMembersRequestSchema,
  AssignMembersResponseSchema,
  BootstrapResponseSchema,
  CreateLeadRequestSchema,
  CreateLeadResponseSchema,
  ImportLeadsRequestSchema,
  ImportLeadsResponseSchema,
  DeleteLeadRequestSchema,
  DeleteLeadResponseSchema,
  UpdateLeadRequestSchema,
  UpdateLeadResponseSchema,
  type AssignMembersRequest,
  type AssignMembersResponse,
  type BootstrapResponse,
  type CreateLeadRequest,
  type CreateLeadResponse,
  type ImportLeadsRequest,
  type ImportLeadsResponse,
  type DeleteLeadRequest,
  type DeleteLeadResponse,
  type UpdateLeadRequest,
  type UpdateLeadResponse
} from '../../../shared/contracts/appContracts';
import { ApiClient } from '../../services/apiClient';

export class HttpLeadRepository implements LeadRepository {
  constructor(private readonly apiClient: ApiClient) {}

  async getBootstrap(
    campaignId?: string | null,
    assigneeEmail?: string | null,
    metadataOnly = false
  ): Promise<BootstrapResponse> {
    const params = new URLSearchParams();
    if (metadataOnly) params.set('metadataOnly', '1');
    if (campaignId) {
      params.set('campaignId', campaignId);
    }
    if (assigneeEmail) {
      params.set('assignee', assigneeEmail);
    }
    const query = params.toString();
    const response = await this.apiClient.get<unknown>(
      '/api/bootstrap' + (query ? '?' + query : '')
    );
    return BootstrapResponseSchema.parse(response);
  }

  async assignMembers(
    payload: AssignMembersRequest
  ): Promise<AssignMembersResponse> {
    const parsed = AssignMembersRequestSchema.parse(payload);
    const response = await this.apiClient.post<unknown>(
      '/api/leads?action=assign',
      parsed
    );
    return AssignMembersResponseSchema.parse(response);
  }

  async transferLeads(
    payload: TransferLeadsRequest
  ): Promise<TransferLeadsResponse> {
    const parsed = TransferLeadsRequestSchema.parse(payload);
    return TransferLeadsResponseSchema.parse(
      await this.apiClient.post<unknown>(
        '/api/leads?action=transfer',
        parsed,
        125_000
      )
    );
  }
  async updateLead(payload: UpdateLeadRequest): Promise<UpdateLeadResponse> {
    const parsed = UpdateLeadRequestSchema.parse(payload);
    const response = await this.apiClient.put<unknown>(
      '/api/leads?id=' + encodeURIComponent(parsed.id),
      parsed
    );
    return UpdateLeadResponseSchema.parse(response);
  }

  async createLead(payload: CreateLeadRequest): Promise<CreateLeadResponse> {
    const parsed = CreateLeadRequestSchema.parse(payload);
    const response = await this.apiClient.post<unknown>('/api/leads', parsed);
    return CreateLeadResponseSchema.parse(response);
  }

  async importLeads(payload: ImportLeadsRequest): Promise<ImportLeadsResponse> {
    const parsed = ImportLeadsRequestSchema.parse(payload);
    const response = await this.apiClient.post<unknown>(
      '/api/leads?action=import',
      parsed,
      20_000
    );
    return ImportLeadsResponseSchema.parse(response);
  }

  async deleteLead(payload: DeleteLeadRequest): Promise<DeleteLeadResponse> {
    const parsed = DeleteLeadRequestSchema.parse(payload);
    const response = await this.apiClient.delete<unknown>(
      '/api/leads?id=' + encodeURIComponent(parsed.id),
      parsed
    );
    return DeleteLeadResponseSchema.parse(response);
  }
}
