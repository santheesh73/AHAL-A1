import type { components } from '@ahal/contracts/generated';

/**
 * Response shapes as the generated client returns them. Cache data uses these (not the Zod
 * `z.infer` types): they are what openapi-fetch hands back, and the generated `Timestamp`,
 * `Cursor` and `PredictionId` are nullable there (see docs/agents/api-requests.md).
 */
export type Schemas = components['schemas'];
export type PredictionReportData = Schemas['PredictionReport'];
export type AffectedItemData = PredictionReportData['items'][number];
export type RepoSettingsData = Schemas['RepoSettings'];
export type RepoOverviewData = Schemas['RepoOverview'];
export type AccuracyData = Schemas['AccuracyResponse'];
export type BacktestData = NonNullable<AccuracyData['backtest']>;
export type BaselineMethodData = Schemas['BaselineMethod'];
