import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import reportMock from '../../../../../shared/contracts/mocks/E10/high.json';
import graphMock from '../../../../../shared/contracts/mocks/E11/small.json';
import { NodeDetails } from './NodeDetails';

import type { PredictionReportData, Schemas } from '@/lib/types';
import { renderWithProviders } from '@/test/render';

type Node = Schemas['GraphResponse']['nodes'][number];
const report = reportMock.body as unknown as PredictionReportData;
const base = graphMock.body.nodes[0] as unknown as Node;
const show = (node: Partial<Node>, items = report.items) =>
  renderWithProviders(
    <NodeDetails node={{ ...base, ...node }} report={{ ...report, items }} focusOnOpen={false} onClose={() => {}} />,
  );
const NOTE = /this one is not among them/;

describe('NodeDetails', () => {
  it("a node is an item when the report has its id, whatever the id looks like", () => {
    const id = 'any-id-the-api-picks';
    show({ id, isChanged: false }, [{ ...report.items[0]!, id }, ...report.items.slice(1)]);
    expect(screen.getByRole('list', { name: 'Evidence path' })).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('says so when an affected node is not among the items shown', () => {
    show({ id: 'any-other-id', isChanged: false });
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Evidence path' })).not.toBeInTheDocument();
  });

  it('a changed symbol is not an item, so it gets no note', () => {
    show({ id: 'item_looks_like_one', isChanged: true });
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });
});
