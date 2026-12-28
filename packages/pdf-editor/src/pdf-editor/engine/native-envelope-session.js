import { RebindStatus } from './bindings.js';
import { migrateNativeEnvelopeLocator } from './native-envelope-bindings.js';

function isAnnotationBinding(binding) {
  return binding?.kind === 'annotation' ||
    Number.isSafeInteger(binding?.annotationObjectNumber) ||
    Number.isSafeInteger(binding?.locator?.annotationObjectNumber);
}

function topLevelIndex(locator) {
  return locator?.nested === true ? locator.parentObjectIndex : locator?.objectIndex;
}

function migrateLogicalTextGroup(group, validated, pageIndex, selected) {
  if (!group || !Array.isArray(group.members)) return group;
  const members = group.members.map(member => {
    if (!member?.locator || selected.has(topLevelIndex(member.locator))) {
      throw new TypeError('An unrelated logical text group overlaps the replaced native envelope.');
    }
    const locator = migrateNativeEnvelopeLocator(validated, pageIndex, member.locator);
    if (!locator) {
      throw new TypeError('An unrelated logical text group lost a physical member.');
    }
    return Object.freeze({ ...member, locator });
  });
  return Object.freeze({ ...group, members: Object.freeze(members) });
}

/**
 * Plan the exact session-state migration after one successful native envelope
 * COW. The returned maps are detached; neither the input maps nor their
 * binding/group objects are mutated.
 */
export function planNativeEnvelopeSessionMigration({
  bindings,
  semanticBindings,
  groups,
  pageIndex,
  currentEpoch,
  targetId,
  validated,
} = {}) {
  if (!(bindings instanceof Map) || !(semanticBindings instanceof Map) ||
      !(groups instanceof Map)) {
    throw new TypeError('Session binding, semantic-binding, and group maps are required.');
  }
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 ||
      !Number.isSafeInteger(currentEpoch) || currentEpoch < 0 ||
      typeof targetId !== 'string' || !targetId) {
    throw new TypeError('An exact page, epoch, and target Stable ID are required.');
  }
  const target = bindings.get(targetId);
  if (!target || target.pageIndex !== pageIndex || isAnnotationBinding(target) ||
      target.status !== RebindStatus.BOUND || target.pageEpoch !== currentEpoch ||
      target.locator?.nested === true) {
    throw new TypeError('The replacement target must be one current bound top-level native object.');
  }
  const selected = new Set(validated?.selectedIndices || []);
  if (!selected.has(topLevelIndex(target.locator))) {
    throw new TypeError('The target locator is not a selected envelope member.');
  }
  // Validate the actual historical locator before projecting a non-primary
  // semantic carrier onto the surviving primary. Never let reconstruction of
  // that primary canonicalize malformed caller/session identity fields.
  migrateNativeEnvelopeLocator(validated, pageIndex, target.locator);
  const primaryOldIndex = validated.primaryOldIndex;
  const primaryLocator = {
    ...target.locator,
    objectIndex: primaryOldIndex,
    objectId: `p${pageIndex}:o${primaryOldIndex}`,
  };
  const targetLocator = migrateNativeEnvelopeLocator(
    validated, pageIndex, primaryLocator,
  );
  if (!targetLocator) throw new TypeError('The native primary mapping is missing.');

  const futureEpoch = currentEpoch + 1;
  const plannedBindings = new Map();
  const retiredStableIds = new Set();
  for (const [stableId, binding] of bindings) {
    if (binding?.pageIndex !== pageIndex || isAnnotationBinding(binding)) {
      plannedBindings.set(stableId, binding);
      continue;
    }
    if (binding.status !== RebindStatus.BOUND || binding.pageEpoch !== currentEpoch) {
      throw new TypeError('A stale, missing, or ambiguous page binding cannot be stamped as exact.');
    }
    if (stableId === targetId) {
      const migrated = { ...binding, locator: targetLocator, pageEpoch: futureEpoch };
      delete migrated.logicalTextGroup;
      plannedBindings.set(stableId, migrated);
      continue;
    }
    const logicalTextGroup = migrateLogicalTextGroup(
      binding.logicalTextGroup, validated, pageIndex, selected,
    );
    const locator = migrateNativeEnvelopeLocator(validated, pageIndex, binding.locator);
    if (selected.has(topLevelIndex(binding.locator))) {
      retiredStableIds.add(stableId);
      continue;
    }
    if (!locator) {
      retiredStableIds.add(stableId);
      continue;
    }
    plannedBindings.set(stableId, {
      ...binding,
      locator,
      pageEpoch: futureEpoch,
      ...(logicalTextGroup ? { logicalTextGroup } : {}),
    });
  }

  const plannedSemanticBindings = new Map(
    [...semanticBindings].filter(([, stableId]) => !retiredStableIds.has(stableId)),
  );
  const plannedGroups = new Map();
  for (const [groupId, members] of groups) {
    if (!Array.isArray(members)) {
      throw new TypeError('Every session group must contain a member array.');
    }
    const filtered = members.filter(stableId => !retiredStableIds.has(stableId));
    if (filtered.length || members.length === 0) {
      plannedGroups.set(groupId, Object.freeze([...filtered]));
    }
  }
  return Object.freeze({
    bindings: plannedBindings,
    semanticBindings: plannedSemanticBindings,
    groups: plannedGroups,
    retiredStableIds: Object.freeze([...retiredStableIds]),
    targetId,
    targetLocator,
    futureEpoch,
  });
}
