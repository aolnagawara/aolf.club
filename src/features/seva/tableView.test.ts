import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateLeadRequest } from '../../../shared/contracts/appContracts';
import { sevaWorkspace } from './sevaWorkspace';

function setup() {
  const updateLead = vi.fn(async (payload: UpdateLeadRequest) => ({
    lead: { id: payload.id, lastUpdated: '2026-11-17T10:00:00.000Z' }
  }));
  vi.stubGlobal('window', { appRuntime: { updateLead } });
  const app = sevaWorkspace();
  app.leadQueueView = 'table';
  app.statusOptions = ['Response', 'Connected', 'Call Back'];
  app.appConfig.programs = app.defaultPrograms;
  app.refreshProgramCaches();
  const lead = app.normalizeLead({
    id: 'test-lead',
    name: 'Aarav Sharma',
    status: 'Connected',
    notes: 'Original notes',
    wishlistPrograms: ['HP']
  });
  app.leads = [lead];
  return { app, lead, updateLead };
}

describe('table lead editor', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('discards changes made through shared pickers when the edit sheet is cancelled', async () => {
    const { app, lead, updateLead } = setup();
    app.openLeadEdit(lead, null);
    const draft = app.tableEditDraft!;
    app.openOptionSheet('status', draft);
    await app.applyOptionSelection('Call Back');
    app.openProgramEditor(draft);
    app.toggleProgramSelection('wishlist', 'DSN');
    app.applyProgramEditor();
    app.openFollowUpPicker(draft);
    app.followUpDraft = '2026-11-21T17:30';
    await app.applyFollowUpPicker();
    app.closeLeadEdit();
    await app.flushPendingSaves();

    expect(draft).toMatchObject({
      status: 'Call Back',
      wishlistPrograms: expect.arrayContaining(['HP', 'DSN']),
      followUp: '2026-11-21T17:30'
    });
    expect(lead).toMatchObject({
      status: 'Connected',
      wishlistPrograms: ['HP'],
      followUp: 'Follow-up'
    });
    expect(updateLead).not.toHaveBeenCalled();
  });

  it('validates and saves a corrected mobile number from the shared editor', async () => {
    const { app, lead, updateLead } = setup();
    app.leadQueueView = 'cards';
    app.openLeadEdit(lead, null);
    app.tableEditDraft!.mobile = '123';
    await app.saveTableLeadEdit();
    expect(app.tableEditError).toMatch(/valid 10-digit/);
    expect(updateLead).not.toHaveBeenCalled();
    app.tableEditDraft!.mobile = '+91 98765 43210';
    await app.saveTableLeadEdit();
    expect(updateLead).toHaveBeenCalledWith(
      expect.objectContaining({ mobile: '9876543210' })
    );
    expect(lead.mobile).toBe('9876543210');
    expect(lead._phoneDigits).toBe('9876543210');
  });

  it('keeps a failed draft available for retry and updates the shared record only after saving', async () => {
    const { app, lead, updateLead } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    updateLead.mockRejectedValueOnce(new Error('Unable to save the record.'));
    app.openLeadEdit(lead, null);
    app.tableEditDraft!.name = 'Aarav S.';
    app.tableEditDraft!.notes = 'Call after five';

    await app.saveTableLeadEdit();

    expect(lead.name).toBe('Aarav Sharma');
    expect(lead.notes).toBe('Original notes');
    expect(app.tableEditDraft?.notes).toBe('Call after five');
    expect(app.tableEditError).toMatch(/unable to save/i);

    await app.saveTableLeadEdit();

    expect(updateLead).toHaveBeenCalledTimes(2);
    expect(updateLead.mock.calls[1][0]).not.toHaveProperty('mobile');
    expect(app.tableEditDraft).toBeNull();
    expect(lead).toMatchObject({
      name: 'Aarav S.',
      notes: 'Call after five',
      _nameLower: 'aarav s.',
      isDirty: false,
      lastSavedAt: '2026-11-17T10:00:00.000Z'
    });
  });
});

describe('responsive lead workspace', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('forces a table on laptops and restores the mobile preference after resizing without losing unsaved edits', async () => {
    let onChange: ((event: MediaQueryListEvent) => void) | undefined;
    const remove = vi.fn();
    const setItem = vi.fn();
    const query = {
      matches: true,
      addEventListener: vi.fn(
        (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          onChange = listener;
        }
      ),
      removeEventListener: remove
    };
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => query),
      localStorage: { getItem: () => 'cards', setItem }
    });
    const app = sevaWorkspace();
    app.restoreLeadQueueView();
    const lead = app.normalizeLead({
      id: 'one',
      name: 'Unsaved lead',
      notes: 'Keep this note'
    });
    app.leads = [lead];
    app.markLeadDirty(lead);
    app.initResponsiveLayout();
    expect(window.matchMedia).toHaveBeenCalledWith('(min-width: 1024px)');
    expect(app.isTableLayout()).toBe(true);
    await app.selectLeadQueueView('table');
    expect(app.leadQueueView).toBe('cards');
    expect(setItem).not.toHaveBeenCalled();
    onChange!({ matches: false } as MediaQueryListEvent);
    expect(app.isTableLayout()).toBe(false);
    expect(app.leads[0]).toBe(lead);
    expect(lead.notes).toBe('Keep this note');
    expect(lead.isDirty).toBe(true);
    app.destroyResponsiveLayout();
    expect(remove).toHaveBeenCalledWith('change', onChange);
  });

  it('shows every matching row on desktop while preserving mobile pagination', () => {
    const { app } = setup();
    app.leads = Array.from({ length: 60 }, (_, i) =>
      app.normalizeLead({
        id: String(i),
        name: `Lead ${i}`,
        quality: i < 40 ? 'Hot' : 'Cold'
      })
    );
    app.selectedFilter = 'hot';
    app.pageSize = 25;
    app.isDesktopLayout = true;
    expect(app.displayedLeads()).toHaveLength(40);
    app.isDesktopLayout = false;
    expect(app.displayedLeads()).toHaveLength(25);
  });

  it('selects and clears matching rows without affecting hidden selections', () => {
    const { app } = setup();
    app.leads = [
      app.normalizeLead({ id: 'hot', quality: 'Hot' }),
      app.normalizeLead({ id: 'cold', quality: 'Cold' })
    ];
    app.selectedFilter = 'hot';
    app.selectedIds = new Set(['cold']);
    app.toggleDesktopLeadSelection();
    expect(app.areAllDesktopLeadsSelected()).toBe(true);
    expect([...app.selectedIds]).toEqual(['cold', 'hot']);
    app.toggleDesktopLeadSelection();
    expect([...app.selectedIds]).toEqual(['cold']);
    app.isBulkActionPending = true;
    app.toggleDesktopLeadSelection();
    expect([...app.selectedIds]).toEqual(['cold']);
  });

  it('saves a desktop picker change immediately even when mobile preference is cards', async () => {
    const { app, lead, updateLead } = setup();
    app.leadQueueView = 'cards';
    app.isDesktopLayout = true;
    await app.applyLeadPickerValue(lead, 'quality', 'Warm');
    expect(updateLead).toHaveBeenCalledWith(
      expect.objectContaining({ quality: 'Warm' })
    );
    expect(lead.isDirty).toBe(false);
  });
});
