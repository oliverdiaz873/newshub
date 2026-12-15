import { createHash, createHmac } from 'node:crypto';
import {
  generateStorageKey,
  isValidStorageKey,
  type StorageConfig,
} from './storage-config';
import type { MediaStorage, StorageDelivery } from './storage.service';

/**
 * Minimal S3-compatible storage (Tigris target) behind the MediaStorage
 * contract. Implemented directly on global `fetch` + AWS Signature
 * Version 4 (`node:crypto`) because the operations this module needs
 * are two headers and four verbs (PUT/GET/HEAD/DELETE single objects);
 * no extra dependency is installed for it. To use the AWS SDK instead,
 * replace only the sender below — the provider contract and tests'
 * injection point stay the same.
 *
 * The bucket is PRIVATE: objects are read exclusively through the
 * API's `/api/v1/media/:id/content` proxy route (see MediaService).
 * This module never mints public or presigned URLs.
 */

export interface S3FetchRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Buffer;
}

export interface S3FetchResponse {
  status: number;
  body: Buffer | null;
}

/** Injectable transport so unit tests never touch a real bucket. */
export type S3Sender = (request: S3FetchRequest) => Promise<S3FetchResponse>;

export const DEFAULT_S3_TIMEOUT_MS = 15_000;

/**
 * Real transport: global fetch with a per-request abort timeout.
 * Non-GET responses (and error responses) have their bodies cancelled
 * when present so connections are not left hanging unread.
 */
export function createFetchS3Sender(timeoutMs: number = DEFAULT_S3_TIMEOUT_MS): S3Sender {
  return async (request) => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (request.method === 'GET' && response.status >= 200 && response.status < 300) {
      return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
    }
    try {
      await response.body?.cancel();
    } catch {
      // Best effort only; the status line already carries the outcome.
    }
    return { status: response.status, body: null };
  };
}

export const fetchS3Sender: S3Sender = createFetchS3Sender();

type S3Config = Extract<StorageConfig, { provider: 's3' }>;

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/**
 * AWS Signature Version 4 authorization header. Pure and exported for
 * tests: the canonical request is built exactly per the SigV4 spec
 * (headers must be the lowercase name → trimmed value map for
 * `signedHeaders`, in sorted order).
 */
export function computeSigv4Authorization(params: {
  method: string;
  canonicalUri: string;
  canonicalQuerystring: string;
  headers: Record<string, string>;
  signedHeaders: string[];
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  amzDate: string;
}): string {
  const canonicalHeaders = params.signedHeaders
    .map((name) => `${name}:${params.headers[name]}\n`)
    .join('');
  const canonicalRequest = [
    params.method,
    params.canonicalUri,
    params.canonicalQuerystring,
    canonicalHeaders,
    params.signedHeaders.join(';'),
    params.payloadHash,
  ].join('\n');

  const dateStamp = params.amzDate.slice(0, 8);
  const scope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', params.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, params.region);
  const kService = hmac(kRegion, params.service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');

  return (
    `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${scope}, ` +
    `SignedHeaders=${params.signedHeaders.join(';')}, Signature=${signature}`
  );
}

function amzDateNow(now = new Date()): string {
  return now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

export class S3StorageService implements MediaStorage {
  private readonly endpointUrl: URL;

  constructor(
    private readonly config: S3Config,
    sender?: S3Sender,
  ) {
    this.endpointUrl = new URL(config.endpoint);
    this.sender = sender ?? createFetchS3Sender(config.timeoutMs);
  }

  private readonly sender: S3Sender;

  /**
   * Virtual-hosted style (`https://<bucket>.<endpoint-host>/<key>`),
   * falling back to path style for bucket names containing dots
   * (dots break single-label wildcard TLS certificates).
   */
  private objectUrl(key: string): URL {
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    const basePath = this.endpointUrl.pathname.replace(/\/+$/, '');
    if (this.config.bucket.includes('.')) {
      return new URL(`${this.config.endpoint}/${this.config.bucket}/${encodedKey}`);
    }
    const port = this.endpointUrl.port ? `:${this.endpointUrl.port}` : '';
    return new URL(
      `${this.endpointUrl.protocol}//${this.config.bucket}.${this.endpointUrl.hostname}${port}${basePath}/${encodedKey}`,
    );
  }

  private async send(
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE',
    key: string,
    body?: Buffer,
    contentType?: string,
  ): Promise<S3FetchResponse> {
    const url = this.objectUrl(key);
    const payloadHash = sha256Hex(body ?? Buffer.alloc(0));
    const amzDate = amzDateNow();

    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headers['content-type'] = contentType;
    const signedHeaders = Object.keys(headers).sort();

    const authorization = computeSigv4Authorization({
      method,
      canonicalUri: url.pathname,
      canonicalQuerystring: url.search.startsWith('?') ? url.search.slice(1) : '',
      headers,
      signedHeaders,
      payloadHash,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      region: this.config.region,
      service: 's3',
      amzDate,
    });

    let response: S3FetchResponse;
    try {
      response = await this.sender({
        url: url.toString(),
        method,
        headers: { ...headers, authorization },
        body,
      });
    } catch {
      // Transport errors may embed request details; surface none of it.
      throw new Error('[storage] S3 request failed (network error).');
    }
    return response;
  }

  private requireSuccess(status: number, operation: string): void {
    if (status < 200 || status >= 300) {
      throw new Error(`[storage] S3 ${operation} failed with status ${status}.`);
    }
  }

  async save(bytes: Buffer, ext: string, contentType?: string): Promise<string> {
    const key = generateStorageKey(ext);
    let response: S3FetchResponse;
    try {
      response = await this.send('PUT', key, bytes, contentType);
    } catch {
      // Ambiguous outcome: the object may have been stored before the
      // transport failed. The key is not secret — surface it so the
      // object can be found/removed operationally instead of orphaned
      // invisibly under an unknown key.
      throw new Error(
        `[storage] S3 PUT failed (network error); object key may exist: ${key}.`,
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `[storage] S3 PUT failed with status ${response.status}; object key may exist: ${key}.`,
      );
    }
    return key;
  }

  async read(key: string): Promise<Buffer | null> {
    const delivery = await this.deliver(key);
    return delivery?.kind === 'bytes' ? delivery.bytes : null;
  }

  async exists(key: string): Promise<boolean> {
    if (!isValidStorageKey(key)) return false;
    const response = await this.send('HEAD', key);
    if (response.status === 404) return false;
    this.requireSuccess(response.status, 'HEAD');
    return true;
  }

  async remove(key: string): Promise<void> {
    if (!isValidStorageKey(key)) return;
    const response = await this.send('DELETE', key);
    // S3 DELETE is idempotent: 204 even when the object never existed.
    if (response.status === 404) return;
    this.requireSuccess(response.status, 'DELETE');
  }

  async deliver(key: string): Promise<StorageDelivery | null> {
    if (!isValidStorageKey(key)) return null;
    const response = await this.send('GET', key);
    if (response.status === 404) return null;
    this.requireSuccess(response.status, 'GET');
    if (response.body === null) {
      // Objects written through the API always have bytes (upload
      // validation rejects empty/non-images); a 200 without a body is
      // a broken transport response, not a zero-byte image.
      throw new Error('[storage] S3 GET returned an empty body.');
    }
    return { kind: 'bytes', bytes: response.body };
  }
}
