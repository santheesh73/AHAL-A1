import { createFileRoute, notFound } from '@tanstack/react-router';

import { ComponentGallery } from './-dev/ComponentGallery';

/** Dev-only gallery of every shared component variant. Not found in production builds. */
export const Route = createFileRoute('/__dev/components')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: ComponentGallery,
});
