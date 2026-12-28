import React from 'react';
import { RecoveryChoice } from '../index.js';
import { defineGalleryEntry } from './registry.js';

const noop = () => {};
const recovery = (count, tryLegacy, readOnly = false) => <div style={{ width: 464, maxWidth: '100%', overflow: 'hidden', paddingBottom: 60 }}>
  <RecoveryChoice readOnly={readOnly} choice={{ description: 'Moved text “Market Street” on page 2',
    count, tryLegacy, retry: noop, saveCopy: noop, accept: noop }} />
</div>;

defineGalleryEntry({
  id: 'recovery-choice',
  title: 'RecoveryChoice',
  wide: true,
  cells: () => [
    { label: 'earlier changes available', node: recovery(1) },
    { label: 'old draft with an uncertain line', node: recovery(31, noop) },
    { label: 'read only', node: recovery(2, null, true) },
  ],
});
