/**
 * The only place in the worker that performs outbound HTTP delivery. Model provider calls
 * remain exclusively in src/models/; this transport is for signed tenant webhook delivery.
 */
export interface HttpTransportResponse {
  status: number;
  bodyText: string;
}

export interface HttpTransport {
  post(url: string, body: string, headers: Record<string, string>): Promise<HttpTransportResponse>;
}

export class FetchHttpTransport implements HttpTransport {
  async post(url: string, body: string, headers: Record<string, string>): Promise<HttpTransportResponse> {
    const response = await globalThis.fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, bodyText: await response.text() };
  }
}
