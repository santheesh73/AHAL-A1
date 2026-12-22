/**
 * Spec §16 (1), decided by default: no analytics in v1. Key actions carry a
 * `data-analytics` attribute so a tool can be added later without touching the screens.
 * Names live here only, so they cannot drift.
 */
export const ANALYTICS = {
  signIn: 'sign-in',
  signOut: 'sign-out',
  copyTestCommand: 'copy-test-command',
  openGraph: 'open-graph',
  markAsWrong: 'mark-as-wrong',
  undoDismissal: 'undo-dismissal',
  saveSettings: 'save-settings',
  loadMore: 'load-more',
  viewAsTable: 'view-as-table',
  copyFingerprint: 'copy-fingerprint',
  onboardingStep: 'onboarding-step',
  onboardingDismiss: 'onboarding-dismiss',
} as const;

export type AnalyticsName = (typeof ANALYTICS)[keyof typeof ANALYTICS];
