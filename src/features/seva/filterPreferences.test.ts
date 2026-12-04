import { afterEach, describe, expect, it, vi } from 'vitest';
import { sevaWorkspace } from './sevaWorkspace';

afterEach(() => vi.unstubAllGlobals());
function environment() {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value)
    }
  });
  const app = sevaWorkspace();
  app.volunteerEmail = 'Volunteer@Example.com';
  app.selectedCampaignId = 'month-a';
  app.filterOptions = [
    { id: 'all', label: 'All' },
    { id: 'hot', label: 'Hot' }
  ];
  app.appConfig.programs = [{ code: 'HP', label: 'HP' }];
  return { app, storage };
}

describe('persistent lead filters', () => {
  it('restores all filters across a new workspace and isolates users and campaigns', () => {
    const { app } = environment();
    Object.assign(app, {
      selectedFilter: 'hot',
      metricFilter: 'due',
      programFilter: 'HP',
      searchQuery: 'Sandip'
    });
    app.saveLeadFilters();
    const loaded = sevaWorkspace();
    Object.assign(loaded, {
      volunteerEmail: 'volunteer@example.com',
      selectedCampaignId: 'month-a',
      filterOptions: app.filterOptions,
      appConfig: app.appConfig
    });
    loaded.restoreLeadFilters();
    expect([
      loaded.selectedFilter,
      loaded.metricFilter,
      loaded.programFilter,
      loaded.searchQuery
    ]).toEqual(['hot', 'due', 'HP', 'Sandip']);
    loaded.selectedCampaignId = 'month-b';
    loaded.restoreLeadFilters();
    expect([
      loaded.selectedFilter,
      loaded.metricFilter,
      loaded.programFilter,
      loaded.searchQuery
    ]).toEqual(['all', 'all', '', '']);
    loaded.selectedCampaignId = 'month-a';
    loaded.volunteerEmail = 'another@example.com';
    loaded.restoreLeadFilters();
    expect(loaded.searchQuery).toBe('');
  });
  it('persists reset and does not overwrite filters while a bootstrap is in progress', () => {
    const { app, storage } = environment();
    app.searchQuery = 'keep';
    app.saveLeadFilters();
    app.isLoadingBootstrap = true;
    app.searchQuery = '';
    app.saveLeadFilters();
    expect([...storage.values()][0]).toContain('keep');
    app.isLoadingBootstrap = false;
    app.clearLeadFilters();
    app.searchQuery = 'temporary';
    app.restoreLeadFilters();
    expect(app.searchQuery).toBe('');
  });
  it('ignores invalid values and works when storage is blocked', () => {
    const { app, storage } = environment();
    storage.set(
      'aolf.leadFilters.volunteer@example.com.month-a',
      JSON.stringify({
        selectedFilter: 'deleted',
        metricFilter: 'invalid',
        programFilter: 'unknown',
        searchQuery: 3
      })
    );
    app.restoreLeadFilters();
    expect([
      app.selectedFilter,
      app.metricFilter,
      app.programFilter,
      app.searchQuery
    ]).toEqual(['all', 'all', '', '']);
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('blocked');
      }
    });
    expect(() => {
      app.saveLeadFilters();
      app.restoreLeadFilters();
    }).not.toThrow();
  });
});
