import React from 'react';
import { PageActions } from '../../interaction/page-actions.jsx';
import { defineGalleryEntry } from './registry.js';

defineGalleryEntry({
  id: 'page-actions',
  title: 'Pages panel actions',
  kind: 'surface',
  cells: () => [
    { label: 'first page', node: <PageActions pageCount={100} selectedPages={[0]} /> },
    { label: 'multiple pages', node: <PageActions pageCount={100} selectedPages={[12, 14]} /> },
    { label: 'only page', node: <PageActions pageCount={1} selectedPages={[0]} /> },
  ],
});
