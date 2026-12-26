import {
  getGeneralAccessModeOptions,
  getGeneralAccessViewModel,
  getWorkspaceAccessViewModel,
  sameInstant,
  withInheritedSuffix,
} from '@/components/share/shareOptions';
import type { GeneralAccessSettings } from '@/components/share/shareOptions';

describe('sameInstant', () => {
  it('treats two null values as equal and null vs a date as different', () => {
    expect(sameInstant(null, null)).toBe(true);
    expect(sameInstant(undefined, undefined)).toBe(true);
    expect(sameInstant(null, '2026-01-01T00:00:00Z')).toBe(false);
    expect(sameInstant('2026-01-01T00:00:00Z', null)).toBe(false);
  });

  it('compares ISO timestamps by instant at API precision across timezone offsets', () => {
    expect(sameInstant('2026-01-01T00:00:00Z', '2026-01-01T00:00:00+00:00')).toBe(true);
    expect(sameInstant('2026-01-01T00:00:00.123456Z', '2026-01-01T02:00:00.123456+02:00')).toBe(
      true
    );
    expect(sameInstant('2026-01-01T00:00:00.100000Z', '2026-01-01T00:00:00.1Z')).toBe(true);
    expect(sameInstant('2026-01-01T00:00:00.123456Z', '2026-01-01T00:00:00.123457Z')).toBe(false);
    expect(sameInstant('2026-01-01T00:00:00.123456789Z', '2026-01-01T00:00:00.123456788Z')).toBe(
      false
    );
    expect(sameInstant('2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z')).toBe(false);
    expect(sameInstant('not-a-date', 'not-a-date')).toBe(false);
    expect(sameInstant('2026-02-30T00:00:00Z', '2026-02-30T00:00:00Z')).toBe(false);
  });
});

describe('withInheritedSuffix', () => {
  it('adds the suffix only to the matching option', () => {
    const options = withInheritedSuffix(
      [
        { value: 'VIEW', label: 'Can view' },
        { value: 'EDIT', label: 'Can edit' },
      ],
      'EDIT'
    );
    expect(options[0].suffix).toBeUndefined();
    expect(options[1]).toEqual({ value: 'EDIT', label: 'Can edit', suffix: 'inherited' });
  });

  it('returns the options unchanged when nothing is inherited', () => {
    const options = [{ value: 'VIEW', label: 'Can view' }];
    expect(withInheritedSuffix(options, null)).toBe(options);
    expect(withInheritedSuffix(options, undefined)).toBe(options);
  });
});

describe('getGeneralAccessViewModel', () => {
  const base = { linkAccessLevel: 'VIEW' } as const;

  it('treats an own link as own access without inherited level', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'ANYONE_WITH_LINK',
      hasActiveLink: true,
    });

    expect(vm.state).toBe('own');
    expect(vm.displayMode).toBe('ANYONE_WITH_LINK');
    expect(vm.hasEffectivePublicLink).toBe(true);
    expect(vm.inheritedLevel).toBeNull();
    expect(vm.inheritedMode).toBeNull();
    expect(vm.showProvenanceBadge).toBe(false);
  });

  it('treats an ancestor grant as inherited and exposes its level', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: false,
      inherited: true,
      inheritedFromId: 'doc-parent',
      inheritedFromTitle: 'Parent Wiki',
      inheritedLinkAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('inherited');
    expect(vm.hasEffectivePublicLink).toBe(true);
    expect(vm.displayMode).toBe('ANYONE_WITH_LINK');
    expect(vm.inheritedLevel).toBe('EDIT');
    expect(vm.inheritedMode).toBeNull();
  });

  it('marks an own link over an ancestor grant as an override with the inherited level', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'ANYONE_WITH_LINK',
      hasActiveLink: true,
      inheritedFromId: 'doc-parent',
      inheritedFromTitle: 'Parent Wiki',
      inheritedLinkAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('own');
    expect(vm.inheritedLevel).toBe('EDIT');
    expect(vm.showProvenanceBadge).toBe(true);
    expect(vm.provenanceBadgePrefix).toBe('Overrides');
    expect(vm.provenanceBadgeTooltip).toBe('Overrides Parent Wiki');
  });

  it('keeps an override whose expiry differs from the ancestor', () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-01T00:00:00Z'));
    try {
      const vm = getGeneralAccessViewModel({
        ...base,
        generalAccessMode: 'ANYONE_WITH_LINK',
        hasActiveLink: true,
        linkExpiresAt: '2027-06-01T00:00:00Z',
        inheritedLinkAccessLevel: 'EDIT',
        inheritedLinkExpiresAt: '2027-05-01T00:00:00Z',
      });

      expect(vm.state).toBe('own');
      expect(vm.inheritedLevel).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('marks a blocked document as private and offers the inherited mode', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: false,
      inheritedFromId: 'doc-parent',
      inheritedFromTitle: 'Parent Wiki',
      linkInheritBlocked: true,
      inheritedLinkAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('blocked');
    expect(vm.hasEffectivePublicLink).toBe(false);
    expect(vm.displayMode).toBe('RESTRICTED');
    expect(vm.inheritedMode).toBe('ANYONE_WITH_LINK');
    expect(vm.inheritedLevel).toBeNull();
    expect(vm.provenanceBadgePrefix).toBe('Blocked from');
    expect(vm.provenanceBadgeTooltip).toBe('Blocks inheritance from Parent Wiki');
  });

  it('reports a fully private document without badges or options', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: false,
    });

    expect(vm.state).toBe('private');
    expect(vm.displayMode).toBe('RESTRICTED');
    expect(vm.inheritedLevel).toBeNull();
    expect(vm.inheritedMode).toBeNull();
    expect(vm.showProvenanceBadge).toBe(false);
  });

  it('falls back safely when settings have not loaded', () => {
    const vm = getGeneralAccessViewModel(null);

    expect(vm.state).toBe('private');
    expect(vm.displayMode).toBe('RESTRICTED');
    expect(vm.hasEffectivePublicLink).toBe(false);
  });

  it('keeps dropdown and helper consistent when the link is active', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: true,
    });

    expect(vm.hasEffectivePublicLink).toBe(true);
    expect(vm.displayMode).toBe('ANYONE_WITH_LINK');
  });

  it('prefers inherited state when own and inherited flags are both set', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'ANYONE_WITH_LINK',
      hasActiveLink: true,
      inherited: true,
      inheritedFromId: 'doc-parent',
      inheritedFromTitle: 'Parent Wiki',
    });

    expect(vm.state).toBe('inherited');
    expect(vm.displayMode).toBe('ANYONE_WITH_LINK');
    expect(vm.hasEffectivePublicLink).toBe(true);
  });

  it('offers the inherit option for a block without a visible source and marks mode only when live', () => {
    const withLive = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: false,
      linkInheritBlocked: true,
      inheritedLinkAccessLevel: 'EDIT',
    });

    expect(withLive.state).toBe('blocked');
    expect(withLive.showInheritOption).toBe(true);
    expect(withLive.inheritedMode).toBe('ANYONE_WITH_LINK');
    expect(withLive.showProvenanceBadge).toBe(false);

    const withoutLive = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'RESTRICTED',
      hasActiveLink: false,
      linkInheritBlocked: true,
      inheritedLinkAccessLevel: null,
    });

    expect(withoutLive.state).toBe('blocked');
    expect(withoutLive.showInheritOption).toBe(true);
    expect(withoutLive.inheritedMode).toBeNull();
  });

  it('identifies expired own link when hasActiveLink is false', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'ANYONE_WITH_LINK',
      hasActiveLink: false,
    });

    expect(vm.state).toBe('expired');
    expect(vm.hasEffectivePublicLink).toBe(false);
    expect(vm.displayMode).toBe('ANYONE_WITH_LINK');
  });

  it('identifies expired link from past linkExpiresAt date', () => {
    const vm = getGeneralAccessViewModel({
      ...base,
      generalAccessMode: 'ANYONE_WITH_LINK',
      hasActiveLink: true,
      linkExpiresAt: '2020-01-01T00:00:00Z',
    });

    expect(vm.state).toBe('expired');
    expect(vm.hasEffectivePublicLink).toBe(false);
  });

  it('has no inherited level when an inherited link carries no level fields', () => {
    const vm = getGeneralAccessViewModel({
      generalAccessMode: 'RESTRICTED',
      linkAccessLevel: null as unknown as GeneralAccessSettings['linkAccessLevel'],
      inherited: true,
    });

    expect(vm.state).toBe('inherited');
    expect(vm.inheritedLevel).toBeNull();
  });

  it('clears inheritedLevel when an expired own link would become a permanent override of an expiring ancestor link', () => {
    const vm = getGeneralAccessViewModel({
      generalAccessMode: 'ANYONE_WITH_LINK',
      linkAccessLevel: 'EDIT',
      hasActiveLink: false,
      inherited: true,
      linkExpiresAt: '2020-01-01T00:00:00Z',
      inheritedLinkAccessLevel: 'EDIT',
      inheritedLinkExpiresAt: '2027-01-01T00:00:00Z',
    });

    expect(vm.state).toBe('inherited');
    expect(vm.inheritedLevel).toBeNull();
  });
});

describe('getWorkspaceAccessViewModel', () => {
  it('renders a space-supplied audience as the resolved setting', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'RESTRICTED',
      workspaceAccessLevel: 'EDIT',
      workspaceInherited: true,
      workspaceInheritedFromKind: 'SPACE',
      workspaceInheritedFromId: 'space-1',
      workspaceInheritedFromTitle: 'Engineering',
      workspaceInheritedAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('inherited');
    expect(vm.hasEffectiveWorkspaceAccess).toBe(true);
    expect(vm.level).toBe('EDIT');
    expect(vm.inheritedLevel).toBe('EDIT');
    expect(vm.inheritedMode).toBeNull();
    expect(vm.showSourceBadge).toBe(true);
    expect(vm.sourceKind).toBe('SPACE');
    expect(vm.sourceBadgePrefix).toBe('From');
    expect(vm.sourceTitle).toBe('Engineering');
  });

  it('lets a page override the space audience like any inherited setting', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'WORKSPACE_MEMBERS',
      workspaceAccessLevel: 'VIEW',
      workspaceInheritedFromKind: 'SPACE',
      workspaceInheritedFromId: 'space-1',
      workspaceInheritedFromTitle: 'Engineering',
      workspaceInheritedAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('own');
    expect(vm.level).toBe('VIEW');
    expect(vm.inheritedLevel).toBe('EDIT');
    expect(vm.sourceKind).toBe('SPACE');
    expect(vm.sourceBadgePrefix).toBe('Overrides');
    expect(vm.sourceBadgeTooltip).toBe('Overrides Engineering');
  });

  it('reports an inherited workspace audience and its ancestor source', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'RESTRICTED',
      workspaceAccessLevel: 'COMMENT',
      workspaceInherited: true,
      workspaceInheritedFromKind: 'PAGE',
      workspaceInheritedFromId: 'doc-parent',
      workspaceInheritedFromTitle: 'Parent Wiki',
      workspaceInheritedAccessLevel: 'COMMENT',
    });

    expect(vm.state).toBe('inherited');
    expect(vm.level).toBe('COMMENT');
    expect(vm.inheritedLevel).toBe('COMMENT');
    expect(vm.sourceKind).toBe('PAGE');
    expect(vm.sourceBadgePrefix).toBe('From');
    expect(vm.sourceBadgeTooltip).toBe('From “Parent Wiki”');
  });

  it('marks an own workspace level over an ancestor as an override', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'WORKSPACE_MEMBERS',
      workspaceAccessLevel: 'EDIT',
      workspaceInheritedFromKind: 'PAGE',
      workspaceInheritedFromId: 'doc-parent',
      workspaceInheritedFromTitle: 'Parent Wiki',
      workspaceInheritedAccessLevel: 'VIEW',
    });

    expect(vm.state).toBe('own');
    expect(vm.inheritedLevel).toBe('VIEW');
    expect(vm.sourceBadgePrefix).toBe('Overrides');
    expect(vm.sourceBadgeTooltip).toBe('Overrides Parent Wiki');
  });

  it('keeps a blocked workspace audience private and offers the inherited mode', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'RESTRICTED',
      workspaceAccessLevel: 'VIEW',
      workspaceInheritBlocked: true,
      workspaceInheritedFromKind: 'SPACE',
      workspaceInheritedFromId: 'space-1',
      workspaceInheritedFromTitle: 'Engineering',
      workspaceInheritedAccessLevel: 'EDIT',
    });

    expect(vm.state).toBe('blocked');
    expect(vm.hasEffectiveWorkspaceAccess).toBe(false);
    expect(vm.displayMode).toBe('RESTRICTED');
    expect(vm.inheritedMode).toBe('WORKSPACE_MEMBERS');
    expect(vm.inheritedLevel).toBeNull();
    expect(vm.sourceKind).toBe('SPACE');
    expect(vm.sourceBadgePrefix).toBe('Blocked from');
    expect(vm.sourceBadgeTooltip).toBe('Blocks inheritance from Engineering');
  });

  it('keeps the state but no source when the API hides an unreachable source', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'RESTRICTED',
      workspaceAccessLevel: 'EDIT',
      workspaceInherited: true,
    });

    expect(vm.state).toBe('inherited');
    expect(vm.hasEffectiveWorkspaceAccess).toBe(true);
    expect(vm.level).toBe('EDIT');
    expect(vm.inheritedLevel).toBe('EDIT');
    expect(vm.showSourceBadge).toBe(false);
    expect(vm.sourceKind).toBeNull();
  });

  it('keeps an empty source title when a source has no title', () => {
    const vm = getWorkspaceAccessViewModel({
      workspaceAccessMode: 'RESTRICTED',
      workspaceAccessLevel: 'EDIT',
      workspaceInheritBlocked: true,
      workspaceInheritedFromId: 'doc-parent',
    });

    expect(vm.showSourceBadge).toBe(true);
    expect(vm.sourceTitle).toBeNull();
    expect(vm.sourceBadgeTooltip).toBe('Blocked from');
  });

  it('falls back safely when workspace settings have not loaded', () => {
    const vm = getWorkspaceAccessViewModel(null);

    expect(vm.state).toBe('private');
    expect(vm.hasEffectiveWorkspaceAccess).toBe(false);
    expect(vm.showSourceBadge).toBe(false);
  });
});

describe('getGeneralAccessModeOptions', () => {
  it('keeps Restricted when the mode is already restricted even without a restrict switch', () => {
    const options = getGeneralAccessModeOptions({
      current: 'RESTRICTED',
      canRestrict: false,
      canAddWorkspace: false,
      canAddLink: false,
    });

    expect(options.map((option) => option.value)).toEqual(['RESTRICTED']);
  });

  it('omits Restricted when the caller may neither restrict nor keep a restricted mode', () => {
    const options = getGeneralAccessModeOptions({
      current: 'WORKSPACE_MEMBERS',
      canRestrict: false,
      canAddWorkspace: false,
      canAddLink: false,
    });

    // Only the option matching current is kept; no INHERIT option exists.
    expect(options.map((option) => option.value)).toEqual(['WORKSPACE_MEMBERS']);
  });

  it('marks the blocked associated mode option with (inherited) and appends INHERIT when requested', () => {
    const options = getGeneralAccessModeOptions({
      current: 'RESTRICTED',
      canRestrict: true,
      canAddWorkspace: true,
      canAddLink: true,
      showInheritOption: true,
      inheritFromTitle: 'Parent Wiki',
      inheritedMode: 'WORKSPACE_MEMBERS',
    });

    const workspaceOption = options.find((option) => option.value === 'WORKSPACE_MEMBERS');
    expect(workspaceOption?.suffix).toBe('inherited');
    expect(options.find((option) => option.value === 'INHERIT')).toEqual({
      value: 'INHERIT',
      label: 'Inherit from Parent Wiki',
    });
  });
});
