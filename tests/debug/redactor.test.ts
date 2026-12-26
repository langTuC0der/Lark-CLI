import { describe, it, expect } from 'vitest';
import { redactProbeEntry, REDACTED_VALUE, type ProbeEntry } from '../../src/debug/redactor.js';

describe('redactProbeEntry', () => {
  it('redacts sensitive headers and nested secret fields while preserving Lark entity fields', () => {
    const entry: ProbeEntry = {
      timestamp: '2026-12-26T00:00:00.000Z',
      method: 'POST',
      url: 'https://acme.larksuite.com/space/api/bitable/v1/app/bascn123/table/tbl456/record',
      status: 200,
      requestHeaders: {
        Cookie: 'session=secret-cookie-val; _csrf_token=csrf123',
        'Set-Cookie': 'bear-session=abc; Path=/; HttpOnly',
        Authorization: 'Bearer secret-jwt-token',
        'Proxy-Authorization': 'Basic dXNlcjpwYXNz',
        'x-csrftoken': 'csrf-header-secret',
        'X-CSRF-Token': 'csrf-header-secret-2',
        'x-session': 'sess-999',
        'x-token': 'tok-999',
        'content-type': 'application/json',
        'x-request-id': 'req-123',
      },
      requestBody: {
        table_id: 'tbl456',
        record_id: 'rec789',
        base_token: 'bascn123',
        fields: {
          Title: 'Project Alpha',
          Owner: 'Alice',
        },
        auth: {
          session_token: 'sess-secret-body',
          _csrf_token: 'csrf-secret-body',
          access_token: 'acc-secret',
          refresh_token: 'ref-secret',
        },
      },
      responseBody: {
        code: 0,
        msg: 'success',
        data: {
          table_id: 'tbl456',
          record_id: 'rec789',
          doc_token: 'doxcn111',
          file_token: 'boxcn222',
          page_token: 'pg333',
          next_page_token: 'pg444',
          wiki_token: 'wikcn555',
          media_token: 'med666',
          folder_token: 'fld777',
          obj_token: 'obj888',
          node_token: 'nod999',
          fields: {
            Title: 'Project Alpha',
          },
          credentials: [
            {
              session_token: 'nested-array-session',
              _csrf_token: 'nested-array-csrf',
              password: 'hunter2',
              secret: 'top-secret',
            },
          ],
        },
      },
    };

    const originalSnapshot = structuredClone(entry);
    const redacted = redactProbeEntry(entry);

    // Must not mutate input
    expect(entry).toEqual(originalSnapshot);

    // Sensitive headers redacted
    expect(redacted.requestHeaders.Cookie).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['Set-Cookie']).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders.Authorization).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['Proxy-Authorization']).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['x-csrftoken']).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['X-CSRF-Token']).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['x-session']).toBe(REDACTED_VALUE);
    expect(redacted.requestHeaders['x-token']).toBe(REDACTED_VALUE);

    // Non-sensitive headers preserved
    expect(redacted.requestHeaders['content-type']).toBe('application/json');
    expect(redacted.requestHeaders['x-request-id']).toBe('req-123');

    // Non-sensitive requestBody fields preserved
    const reqBody = redacted.requestBody as Record<string, unknown>;
    expect(reqBody.table_id).toBe('tbl456');
    expect(reqBody.record_id).toBe('rec789');
    expect(reqBody.base_token).toBe('bascn123');
    expect(reqBody.fields).toEqual({ Title: 'Project Alpha', Owner: 'Alice' });

    // Nested requestBody secrets redacted
    const reqAuth = reqBody.auth as Record<string, unknown>;
    expect(reqAuth.session_token).toBe(REDACTED_VALUE);
    expect(reqAuth._csrf_token).toBe(REDACTED_VALUE);
    expect(reqAuth.access_token).toBe(REDACTED_VALUE);
    expect(reqAuth.refresh_token).toBe(REDACTED_VALUE);

    // Non-sensitive responseBody Lark entity tokens & fields preserved
    const resData = (redacted.responseBody as { data: Record<string, unknown> }).data;
    expect(resData.table_id).toBe('tbl456');
    expect(resData.record_id).toBe('rec789');
    expect(resData.doc_token).toBe('doxcn111');
    expect(resData.file_token).toBe('boxcn222');
    expect(resData.page_token).toBe('pg333');
    expect(resData.next_page_token).toBe('pg444');
    expect(resData.wiki_token).toBe('wikcn555');
    expect(resData.media_token).toBe('med666');
    expect(resData.folder_token).toBe('fld777');
    expect(resData.obj_token).toBe('obj888');
    expect(resData.node_token).toBe('nod999');
    expect(resData.fields).toEqual({ Title: 'Project Alpha' });

    // Nested array secrets redacted
    const creds = resData.credentials as Array<Record<string, unknown>>;
    expect(creds[0]).toEqual({
      session_token: REDACTED_VALUE,
      _csrf_token: REDACTED_VALUE,
      password: REDACTED_VALUE,
      secret: REDACTED_VALUE,
    });
  });

  it('redacts camelCase auth secrets, bare token keys, and sensitive query parameters while preserving safe params', () => {
    const entry: ProbeEntry = {
      timestamp: '2026-12-26T00:00:00.000Z',
      method: 'GET',
      url: 'https://acme.larksuite.com/suite/api/v1/items?table_id=tbl1&page_token=pg2&access_token=secret1&_csrf_token=secret2',
      status: 200,
      requestHeaders: {
        'X-Auth-Token': 'auth-secret',
      },
      requestBody: JSON.stringify({
        sessionToken: 'cam-sess',
        csrfToken: 'cam-csrf',
        idToken: 'cam-id',
        token: 'bare-token',
        baseToken: 'bascnSafe',
        table_id: 'tbl1',
      }),
    };

    const redacted = redactProbeEntry(entry);

    expect(redacted.requestHeaders['X-Auth-Token']).toBe(REDACTED_VALUE);

    const parsedUrl = new URL(redacted.url);
    expect(parsedUrl.searchParams.get('table_id')).toBe('tbl1');
    expect(parsedUrl.searchParams.get('page_token')).toBe('pg2');
    expect(parsedUrl.searchParams.get('access_token')).toBe(REDACTED_VALUE);
    expect(parsedUrl.searchParams.get('_csrf_token')).toBe(REDACTED_VALUE);

    const parsedReqBody = JSON.parse(redacted.requestBody as string) as Record<string, unknown>;
    expect(parsedReqBody.sessionToken).toBe(REDACTED_VALUE);
    expect(parsedReqBody.csrfToken).toBe(REDACTED_VALUE);
    expect(parsedReqBody.idToken).toBe(REDACTED_VALUE);
    expect(parsedReqBody.token).toBe(REDACTED_VALUE);
    expect(parsedReqBody.baseToken).toBe('bascnSafe');
    expect(parsedReqBody.table_id).toBe('tbl1');
  });

  it('redacts multipart/form-data parts and inline secrets in malformed, truncated, or XSSI-prefixed strings', () => {
    const multipartPayload = [
      '------WebKitFormBoundary7MA4YWxkTrZu0gW',
      'Content-Disposition: form-data; name="_csrf_token"',
      '',
      'csrf-multipart-secret',
      '------WebKitFormBoundary7MA4YWxkTrZu0gW',
      'Content-Disposition: form-data; name="session_token"',
      '',
      'sess-multipart-secret',
      '------WebKitFormBoundary7MA4YWxkTrZu0gW',
      'Content-Disposition: form-data; name="table_id"',
      '',
      'tblSafe999',
      '------WebKitFormBoundary7MA4YWxkTrZu0gW',
      'Content-Disposition: form-data; name="payload"',
      'Content-Type: application/json',
      '',
      '{"access_token":"nested-multipart-secret","record_id":"recSafe1"}',
      '------WebKitFormBoundary7MA4YWxkTrZu0gW--',
    ].join('\r\n');

    const truncatedJson =
      '{"table_id":"tblKeep","session_token":"trunc-sess-secret","base_token":"bascnKeep","refresh_token":"trunc-ref';

    const xssiPrefixedJson =
      ')]}\',\n{"table_id":"tblXssi","lark_session":"xssi-sess-secret","doc_token":"doxcnSafe"}';

    const rawTextWithHeaders = [
      'Cookie: session=raw-cookie; _csrf_token=raw-csrf',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
      'X-CSRF-Token: header-line-csrf',
      'note=Bearer raw-bearer-token-value',
      'session_token=inline-kv-secret&table_id=tblInlineSafe',
    ].join('\n');

    const redacted = redactProbeEntry({
      timestamp: '2026-12-26T00:00:00.000Z',
      method: 'POST',
      url: 'https://acme.larksuite.com/suite/api/upload',
      status: 200,
      requestHeaders: { 'content-type': 'multipart/form-data' },
      requestBody: multipartPayload,
      responseBody: {
        truncatedJson,
        xssiPrefixedJson,
        rawTextWithHeaders,
      },
    });

    const reqText = redacted.requestBody as string;
    expect(reqText).not.toContain('csrf-multipart-secret');
    expect(reqText).not.toContain('sess-multipart-secret');
    expect(reqText).not.toContain('nested-multipart-secret');
    expect(reqText).toContain('tblSafe999');
    expect(reqText).toContain('recSafe1');
    expect(reqText).toContain(REDACTED_VALUE);

    const resObj = redacted.responseBody as Record<string, string>;
    expect(resObj.truncatedJson).not.toContain('trunc-sess-secret');
    expect(resObj.truncatedJson).toContain(`"session_token":"${REDACTED_VALUE}"`);
    expect(resObj.truncatedJson).toContain('"table_id":"tblKeep"');
    expect(resObj.truncatedJson).toContain('"base_token":"bascnKeep"');

    expect(resObj.xssiPrefixedJson).not.toContain('xssi-sess-secret');
    expect(resObj.xssiPrefixedJson).toContain(`"lark_session":"${REDACTED_VALUE}"`);
    expect(resObj.xssiPrefixedJson).toContain('"table_id":"tblXssi"');
    expect(resObj.xssiPrefixedJson).toContain('"doc_token":"doxcnSafe"');

    expect(resObj.rawTextWithHeaders).not.toContain('raw-cookie');
    expect(resObj.rawTextWithHeaders).not.toContain('raw-csrf');
    expect(resObj.rawTextWithHeaders).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(resObj.rawTextWithHeaders).not.toContain('header-line-csrf');
    expect(resObj.rawTextWithHeaders).not.toContain('raw-bearer-token-value');
    expect(resObj.rawTextWithHeaders).not.toContain('inline-kv-secret');
    expect(resObj.rawTextWithHeaders).toContain('table_id=tblInlineSafe');
  });

  it('redacts *_session keys, URL credentials, and sensitive URL hash parameters', () => {
    const redacted = redactProbeEntry({
      timestamp: '2026-12-26T00:00:00.000Z',
      method: 'GET',
      url: 'https://alice:hunter2@acme.larksuite.com/suite/api/auth#/callback?access_token=hash-secret&lark_session=hash-sess&table_id=tblHashSafe',
      status: 200,
      requestHeaders: {},
      responseBody: {
        lark_session: 'ls-1',
        feishu_session: 'fs-2',
        user_session: 'us-3',
        passport_session: 'ps-4',
        page_token: 'pg-keep',
      },
    });

    const parsed = new URL(redacted.url);
    expect(redacted.url).not.toContain('alice');
    expect(redacted.url).not.toContain('hunter2');
    expect(decodeURIComponent(parsed.username)).toBe(REDACTED_VALUE);
    expect(decodeURIComponent(parsed.password)).toBe(REDACTED_VALUE);
    expect(parsed.hash).not.toContain('hash-secret');
    expect(parsed.hash).not.toContain('hash-sess');
    expect(parsed.hash).toContain('table_id=tblHashSafe');

    const bareHash = redactProbeEntry({
      timestamp: '2026-12-26T00:00:00.000Z',
      method: 'GET',
      url: 'https://acme.larksuite.com/suite/api/cb#access_token=frag-tok&state=ok',
      status: 200,
      requestHeaders: {},
    });
    expect(bareHash.url).not.toContain('frag-tok');
    expect(bareHash.url).toContain('state=ok');

    expect(redacted.responseBody).toEqual({
      lark_session: REDACTED_VALUE,
      feishu_session: REDACTED_VALUE,
      user_session: REDACTED_VALUE,
      passport_session: REDACTED_VALUE,
      page_token: 'pg-keep',
    });
  });
});
