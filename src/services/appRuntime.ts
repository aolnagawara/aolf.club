import { type TransferLeadsRequest } from '../../shared/contracts/appContracts';
import { authService } from './authService';
import { leadService } from './leadService';
import { courseService } from './courseService';
import type {
  AssignMembersRequest,
  CreateCourseRequest,
  CreateLeadRequest,
  ImportLeadsRequest,
  DeleteCourseRequest,
  DeleteLeadRequest,
  UpdateCourseRequest,
  UpdateLeadRequest
} from '../../shared/contracts/appContracts';

export const appRuntime = {
  async getAuthenticatedUser() {
    return authService.getSessionUser();
  },
  async signInWithGoogle() {
    return authService.signIn();
  },
  async signOut() {
    return authService.signOut();
  },
  async loadBootstrap(
    campaignId?: string | null,
    assigneeEmail?: string | null,
    metadataOnly = false
  ) {
    return leadService.getBootstrap(campaignId, assigneeEmail, metadataOnly);
  },
  async assignMembers(payload: AssignMembersRequest) {
    return leadService.assignMembers(payload);
  },
  async createLead(payload: CreateLeadRequest) {
    return leadService.createLead(payload);
  },
  async importLeads(payload: ImportLeadsRequest) {
    return leadService.importLeads(payload);
  },
  async transferLeads(payload: TransferLeadsRequest) {
    return leadService.transferLeads(payload);
  },
  async updateLead(payload: UpdateLeadRequest) {
    return leadService.updateLead(payload);
  },
  async deleteLead(payload: DeleteLeadRequest) {
    return leadService.deleteLead(payload);
  },
  async listCourses() {
    return courseService.listCourses();
  },
  async createCourse(payload: CreateCourseRequest) {
    return courseService.createCourse(payload);
  },
  async updateCourse(payload: UpdateCourseRequest) {
    return courseService.updateCourse(payload);
  },
  async deleteCourse(payload: DeleteCourseRequest) {
    return courseService.deleteCourse(payload);
  }
};
