export interface Telemetry {
  enabled: boolean;
  shutdown(): Promise<void>;
}

/**
 * OpenTelemetry tracing. A no-op unless `endpoint` (OTEL_EXPORTER_OTLP_ENDPOINT) is set; the SDK is
 * loaded lazily so a disabled setup costs nothing at startup.
 */
export async function initTelemetry(options: {
  serviceName: string;
  endpoint?: string | undefined;
}): Promise<Telemetry> {
  if (!options.endpoint) return { enabled: false, shutdown: () => Promise.resolve() };
  const [{ NodeSDK }, { OTLPTraceExporter }] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
  ]);
  const sdk = new NodeSDK({
    serviceName: options.serviceName,
    traceExporter: new OTLPTraceExporter({
      url: `${options.endpoint.replace(/\/$/, '')}/v1/traces`,
    }),
  });
  sdk.start();
  return { enabled: true, shutdown: () => sdk.shutdown() };
}
