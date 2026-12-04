import {
  TransferLeadsRequestSchema,
  type TransferLeadsRequest,
  type TransferLeadsResponse
} from '../../../shared/contracts/appContracts';
import type { LeadRepository } from '../contracts';
import { withVolunteerTransferNote } from '../../../shared/leadTransfer.js';
import { nanoid } from 'nanoid';
import {
  ALL_LEADS_SCOPE_ID,
  DUPLICATE_LEAD_MOBILE_MESSAGE,
  AssignMembersRequestSchema,
  isAllLeadsScope,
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
  MAX_MEMBERS_PER_VOLUNTEER,
  type AssignMembersRequest,
  type AssignMembersResponse,
  type BootstrapResponse,
  type CreateLeadRequest,
  type CreateLeadResponse,
  type ImportLeadsRequest,
  type ImportLeadsResponse,
  type DeleteLeadRequest,
  type DeleteLeadResponse,
  type Lead,
  type UpdateLeadRequest,
  type UpdateLeadResponse
} from '../../../shared/contracts/appContracts';
import { matchesMemberEngagement } from '../../../shared/memberAssignment';
import { normalizeIndianMobile } from '../../../shared/contracts/indianMobile';
import {
  CHOOSE_MONTH_MESSAGE,
  LeadImportError,
  planLeadImport,
  readPublicGoogleSheet
} from '../../../shared/contracts/leadImport';
import { mockBootstrapData } from './mockData';

export class MockLeadRepository implements LeadRepository {
  private leads: Lead[] = structuredClone(mockBootstrapData.leads);

  private assigneeFor(
    campaignType: 'Leads' | 'Members',
    assigneeEmail?: string | null
  ): string {
    if (campaignType === 'Members') {
      return mockBootstrapData.user.email.toLowerCase();
    }
    const requested = String(
      assigneeEmail || mockBootstrapData.user.email || ''
    )
      .trim()
      .toLowerCase();
    return requested;
  }

  async getBootstrap(
    campaignId?: string | null,
    assigneeEmail?: string | null,
    metadataOnly = false
  ): Promise<BootstrapResponse> {
    if (isAllLeadsScope(campaignId)) {
      const ownerEmail = this.assigneeFor('Leads', assigneeEmail);
      const leadCampaignIds = new Set(
        mockBootstrapData.config.campaigns
          .filter((campaign) => campaign.type === 'Leads')
          .map((campaign) => campaign.id)
      );
      return BootstrapResponseSchema.parse({
        ...mockBootstrapData,
        campaignId: ALL_LEADS_SCOPE_ID,
        leads: metadataOnly
          ? []
          : this.leads
              .filter(
                (lead) =>
                  lead.campaignType === 'Leads' &&
                  lead.assignedVolunteerEmail.trim().toLowerCase() ===
                    ownerEmail &&
                  leadCampaignIds.has(String(lead.campaignId || ''))
              )
              .map((lead) => ({ ...lead }))
      });
    }

    const selectedCampaignId = campaignId || mockBootstrapData.campaignId;
    const selectedCampaign = mockBootstrapData.config.campaigns.find(
      (campaign) => campaign.id === selectedCampaignId
    );

    if (!selectedCampaign) {
      throw new Error('Campaign not found: ' + selectedCampaignId);
    }
    const ownerEmail = this.assigneeFor(selectedCampaign.type, assigneeEmail);

    const payload = {
      ...mockBootstrapData,
      campaignId: selectedCampaign.id,
      leads: metadataOnly
        ? []
        : this.leads
            .filter(
              (lead) =>
                lead.campaignId === selectedCampaign.id &&
                lead.campaignType === selectedCampaign.type &&
                lead.assignedVolunteerEmail.trim().toLowerCase() === ownerEmail
            )
            .map((lead) => ({ ...lead }))
    };

    return BootstrapResponseSchema.parse(payload);
  }

  async assignMembers(
    payload: AssignMembersRequest
  ): Promise<AssignMembersResponse> {
    const parsed = AssignMembersRequestSchema.parse(payload);
    const campaign = mockBootstrapData.config.campaigns.find(
      (item) => item.id === parsed.campaignId
    );
    if (!campaign) {
      throw new Error('CAMPAIGN_NOT_FOUND');
    }
    if (campaign.type !== 'Members') {
      throw new Error('CAMPAIGN_TYPE_MISMATCH');
    }

    const volunteerEmail = mockBootstrapData.user.email.toLowerCase();
    const assignedCount = this.leads.filter(
      (lead) =>
        lead.campaignId === campaign.id &&
        lead.campaignType === 'Members' &&
        lead.assignedVolunteerEmail.toLowerCase() === volunteerEmail
    ).length;
    const availableCapacity = Math.max(
      0,
      MAX_MEMBERS_PER_VOLUNTEER - assignedCount
    );
    const selected = this.leads
      .filter(
        (lead) =>
          lead.campaignId === campaign.id &&
          lead.campaignType === 'Members' &&
          !lead.assignedVolunteerEmail.trim() &&
          matchesMemberEngagement(lead.quality, parsed.engagementLevels)
      )
      .slice(0, Math.min(parsed.count, availableCapacity));

    selected.forEach((lead) => {
      lead.assignedVolunteerEmail = volunteerEmail;
      lead.lastUpdated = 'Just now';
    });

    return AssignMembersResponseSchema.parse({
      success: true,
      requestedCount: parsed.count,
      assignedCount: selected.length,
      remainingCapacity: availableCapacity - selected.length,
      members: selected.map((lead) => ({ ...lead }))
    });
  }

  async transferLeads(
    payload: TransferLeadsRequest
  ): Promise<TransferLeadsResponse> {
    const parsed = TransferLeadsRequestSchema.parse(payload);
    const results: TransferLeadsResponse['results'] = [];
    for (const record of parsed.records) {
      try {
        const result = await this.updateLead({
          ...record,
          assignedVolunteerEmail: parsed.assignedVolunteerEmail
        });
        results.push({ id: record.id, success: true, lead: result.lead });
      } catch {
        results.push({
          id: record.id,
          success: false,
          error: 'Unable to transfer record.'
        });
      }
    }
    return { success: true, results };
  }
  async updateLead(payload: UpdateLeadRequest): Promise<UpdateLeadResponse> {
    const parsed = UpdateLeadRequestSchema.parse(payload);
    const index = this.leads.findIndex(
      (lead) =>
        lead.id === parsed.id && lead.campaignType === parsed.campaignType
    );

    if (index < 0) {
      throw new Error(
        'Lead not found for type: ' + parsed.campaignType + '/' + parsed.id
      );
    }

    const currentAssignee = this.leads[index].assignedVolunteerEmail
      .trim()
      .toLowerCase();
    const targetVolunteerEmail = parsed.assignedVolunteerEmail
      ? parsed.assignedVolunteerEmail.toLowerCase()
      : '';

    if (parsed.mobile !== undefined) {
      if (
        parsed.campaignType === 'Leads' &&
        parsed.mobile !== normalizeIndianMobile(this.leads[index].mobile) &&
        this.leads.some(
          (lead, candidateIndex) =>
            candidateIndex !== index &&
            lead.campaignType === 'Leads' &&
            normalizeIndianMobile(lead.mobile) === parsed.mobile
        )
      ) {
        throw new Error(DUPLICATE_LEAD_MOBILE_MESSAGE);
      }
    }

    this.leads[index] = {
      ...this.leads[index],
      ...parsed,
      ...(targetVolunteerEmail && targetVolunteerEmail !== currentAssignee
        ? { transferredAt: new Date().toISOString() }
        : {}),
      notes: withVolunteerTransferNote(
        parsed.notes ?? this.leads[index].notes,
        currentAssignee,
        targetVolunteerEmail,
        mockBootstrapData.config.volunteers || [],
        new Date().toISOString()
      ),
      lastUpdated: new Date().toISOString()
    };

    return UpdateLeadResponseSchema.parse({
      success: true,
      lead: {
        id: parsed.id,
        transferredAt: this.leads[index].transferredAt,
        lastUpdated: new Date().toISOString()
      }
    });
  }

  async createLead(payload: CreateLeadRequest): Promise<CreateLeadResponse> {
    const parsed = CreateLeadRequestSchema.parse(payload);
    if (parsed.campaignType === 'Leads') {
      const duplicate = this.leads.some(
        (lead) =>
          lead.campaignType === 'Leads' &&
          normalizeIndianMobile(lead.mobile) === parsed.mobile
      );
      if (duplicate) {
        throw new Error(DUPLICATE_LEAD_MOBILE_MESSAGE);
      }
    }
    const lead: Lead = {
      id: nanoid(),
      mobile: parsed.mobile,
      name: parsed.name,
      quality:
        parsed.quality ||
        (parsed.campaignType === 'Members' ? 'Engagement' : 'Quality'),
      followUp: 'Follow-up',
      lastUpdated: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      status: 'Response',
      notes: parsed.notes || '',
      campaignId: parsed.campaignId,
      campaignType: parsed.campaignType,
      assignedVolunteerEmail: mockBootstrapData.user.email,
      wishlistPrograms: parsed.wishlistPrograms || '',
      donePrograms: ''
    };
    this.leads.push(lead);
    return CreateLeadResponseSchema.parse({ success: true, lead });
  }

  async importLeads(payload: ImportLeadsRequest): Promise<ImportLeadsResponse> {
    const parsed = ImportLeadsRequestSchema.parse(payload);
    const campaign = mockBootstrapData.config.campaigns.find(
      (item) => item.id === parsed.campaignId
    );
    if (!campaign || campaign.type !== 'Leads') {
      throw new LeadImportError('INVALID_CAMPAIGN', CHOOSE_MONTH_MESSAGE);
    }
    const rows = await readPublicGoogleSheet(parsed.sheetUrl);
    const existingMobiles = new Set(
      this.leads
        .filter((lead) => lead.campaignType !== 'Members')
        .map((lead) => normalizeIndianMobile(lead.mobile))
        .filter(Boolean)
    );
    const plan = planLeadImport(rows, existingMobiles);
    if (plan.outcome === 'needs_columns') {
      return ImportLeadsResponseSchema.parse({
        success: true,
        outcome: 'needs_columns',
        importedCount: 0,
        skippedCount: 0,
        invalidCount: 0,
        missingColumns: plan.missingColumns,
        leads: []
      });
    }

    const assignee = mockBootstrapData.user.email.toLowerCase();
    const leads: Lead[] = plan.leads.map((item) => ({
      id: nanoid(),
      mobile: item.mobile,
      name: item.name,
      quality: 'Quality',
      followUp: 'Follow-up',
      lastUpdated: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      status: 'Response',
      notes: item.notes,
      campaignId: parsed.campaignId,
      campaignType: 'Leads',
      assignedVolunteerEmail: assignee,
      wishlistPrograms: '',
      donePrograms: ''
    }));
    this.leads.push(...leads);
    return ImportLeadsResponseSchema.parse({
      success: true,
      outcome: 'imported',
      importedCount: leads.length,
      skippedCount: plan.skippedCount,
      invalidCount: plan.invalidCount,
      missingColumns: [],
      leads
    });
  }

  async deleteLead(payload: DeleteLeadRequest): Promise<DeleteLeadResponse> {
    const parsed = DeleteLeadRequestSchema.parse(payload);
    const index = this.leads.findIndex(
      (lead) =>
        lead.id === parsed.id && lead.campaignType === parsed.campaignType
    );
    if (index < 0) {
      throw new Error('Lead not found.');
    }
    this.leads.splice(index, 1);
    return DeleteLeadResponseSchema.parse({
      success: true,
      lead: { id: parsed.id }
    });
  }
}
