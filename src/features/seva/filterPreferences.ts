import type { SevaWorkspaceContext } from './types';

function storageKey(context: SevaWorkspaceContext): string {
  return `aolf.leadFilters.${context.volunteerEmail.trim().toLowerCase()}.${context.selectedCampaignId}`;
}

export function createFilterPreferenceMethods() {
  return {
    saveLeadFilters(this: SevaWorkspaceContext): void {
      if (
        !this.volunteerEmail ||
        !this.selectedCampaignId ||
        this.isLoadingBootstrap
      )
        return;
      try {
        window.localStorage?.setItem(
          storageKey(this),
          JSON.stringify({
            selectedFilter: this.selectedFilter,
            metricFilter: this.metricFilter,
            programFilter: this.programFilter,
            searchQuery: this.searchQuery
          })
        );
      } catch {
        /* Storage may be blocked. */
      }
    },
    restoreLeadFilters(this: SevaWorkspaceContext): void {
      this.selectedFilter = this.filterOptions[0]?.id || 'all';
      this.metricFilter = 'all';
      this.programFilter = '';
      this.searchQuery = '';
      try {
        const saved = JSON.parse(
          window.localStorage?.getItem(storageKey(this)) || '{}'
        );
        if (!saved || typeof saved !== 'object') return;
        if (
          this.filterOptions.some(
            (option) => option.id === saved.selectedFilter
          )
        )
          this.selectedFilter = saved.selectedFilter;
        if (['all', 'due', 'upcoming'].includes(saved.metricFilter))
          this.metricFilter = saved.metricFilter;
        if (
          this.appConfig.programs.some(
            (program) => program.code === saved.programFilter
          )
        )
          this.programFilter = saved.programFilter;
        if (typeof saved.searchQuery === 'string')
          this.searchQuery = saved.searchQuery.slice(0, 500);
      } catch {
        /* Invalid or unavailable storage uses defaults. */
      }
      this.filteredCriteriaKey = '';
    },
    clearLeadFilters(this: SevaWorkspaceContext): void {
      this.selectedFilter = this.filterOptions[0]?.id || 'all';
      this.metricFilter = 'all';
      this.programFilter = '';
      this.searchQuery = '';
      this.saveLeadFilters();
    }
  };
}
