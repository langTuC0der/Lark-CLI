import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PlarkError, UsageError } from '../../src/core/errors.js';
import type { InternalApiClient } from '../../src/transport/internal-api.js';
import { MediaService } from '../../src/shared/media-service.js';

function makeMockApi() {
  const requestMock = vi.fn();
  const uploadBinaryMock = vi.fn();
  const downloadBinaryMock = vi.fn();

  const api = {
    request: requestMock,
    uploadBinary: uploadBinaryMock,
    downloadBinary: downloadBinaryMock,
  } as unknown as InternalApiClient;

  return { api, requestMock, uploadBinaryMock, downloadBinaryMock };
}

describe('MediaService', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-media-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('uploadForBase executes prepare -> merge_block uploadBinary -> finish and returns normalized metadata', async () => {
    const filePath = path.join(tmpDir, 'report.png');
    const payload = Buffer.from('fake-png-binary-content');
    await fs.writeFile(filePath, payload);

    const { api, requestMock, uploadBinaryMock } = makeMockApi();
    requestMock
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: {
          code: 0,
          data: { upload_id: 'up-base-123', block_size: 4194304, num_blocks: 1 },
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: {
          code: 0,
          data: { file_token: 'BL4bbUGGAoUmtrx1g0OlKlxvgcb', version: '7723525947235815183' },
        },
      });
    uploadBinaryMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { code: 0, data: { success_seq_list: [0] } },
    });

    const service = new MediaService(api);
    const result = await service.uploadForBase('bascnBase1', filePath);

    expect(requestMock).toHaveBeenNthCalledWith(1, {
      method: 'POST',
      path: '/space/api/box/upload/prepare/',
      body: {
        mount_point: 'bitable_file',
        mount_node_token: 'bascnBase1',
        name: 'report.png',
        size: payload.byteLength,
        extra: { drive_route_token: 'bascnBase1' },
        size_checker: false,
      },
    });

    expect(uploadBinaryMock).toHaveBeenCalledTimes(1);
    expect(uploadBinaryMock).toHaveBeenCalledWith(
      '/space/api/box/stream/upload/merge_block/',
      { upload_id: 'up-base-123', mount_point: 'bitable_file' },
      { name: 'file', filePath, contentType: 'image/png' },
    );

    expect(requestMock).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/space/api/box/upload/finish/',
      body: {
        upload_id: 'up-base-123',
        num_blocks: 1,
        mount_point: 'bitable_file',
        push_open_history_record: 0,
      },
    });

    expect(result).toEqual({
      fileToken: 'BL4bbUGGAoUmtrx1g0OlKlxvgcb',
      name: 'report.png',
      size: payload.byteLength,
      mimeType: 'image/png',
    });
  });

  it('uploadForDoc uses docx_image mount_point and returns mediaToken metadata', async () => {
    const filePath = path.join(tmpDir, 'diagram.jpg');
    const payload = Buffer.from('fake-jpeg-bytes-12345');
    await fs.writeFile(filePath, payload);

    const { api, requestMock, uploadBinaryMock } = makeMockApi();
    requestMock
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: {
          code: 0,
          data: { upload_id: 'up-doc-456', block_size: 4194304, num_blocks: 1 },
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: {
          code: 0,
          data: { file_token: 'boxcnDocImg789' },
        },
      });
    uploadBinaryMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { code: 0, data: { success_seq_list: [0] } },
    });

    const service = new MediaService(api);
    const result = await service.uploadForDoc('doxcnDoc1', filePath);

    expect(requestMock).toHaveBeenNthCalledWith(1, {
      method: 'POST',
      path: '/space/api/box/upload/prepare/',
      body: {
        mount_point: 'docx_image',
        mount_node_token: 'doxcnDoc1',
        name: 'diagram.jpg',
        size: payload.byteLength,
        extra: { drive_route_token: 'doxcnDoc1' },
        size_checker: false,
      },
    });

    expect(uploadBinaryMock).toHaveBeenCalledWith(
      '/space/api/box/stream/upload/merge_block/',
      { upload_id: 'up-doc-456', mount_point: 'docx_image' },
      { name: 'file', filePath, contentType: 'image/jpeg' },
    );

    expect(requestMock).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/space/api/box/upload/finish/',
      body: {
        upload_id: 'up-doc-456',
        num_blocks: 1,
        mount_point: 'docx_image',
        push_open_history_record: 0,
      },
    });

    expect(result).toEqual({
      mediaToken: 'boxcnDocImg789',
      name: 'diagram.jpg',
      size: payload.byteLength,
    });
  });

  it('rejects missing or empty files with UsageError before calling API', async () => {
    const { api, requestMock, uploadBinaryMock } = makeMockApi();
    const service = new MediaService(api);

    await expect(service.uploadForBase('bascn1', path.join(tmpDir, 'does-not-exist.png'))).rejects.toBeInstanceOf(
      UsageError,
    );

    const emptyFile = path.join(tmpDir, 'empty.txt');
    await fs.writeFile(emptyFile, '');
    await expect(service.uploadForDoc('doxcn1', emptyFile)).rejects.toBeInstanceOf(UsageError);

    expect(requestMock).not.toHaveBeenCalled();
    expect(uploadBinaryMock).not.toHaveBeenCalled();
  });

  it('downloadMedia resolves CDN URL via cdn_url_v2 and calls downloadBinary', async () => {
    const { api, requestMock, downloadBinaryMock } = makeMockApi();
    const outPath = path.join(tmpDir, 'out.xlsx');

    requestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: [
          {
            file_token: 'BL4bbUGG',
            url: 'https://internal-api-drive-stream-sg.larksuitecdn.com/space/api/box/stream/download/all/BL4bbUGG',
          },
        ],
      },
    });
    downloadBinaryMock.mockResolvedValueOnce({ path: outPath, bytes: 1024 });

    const service = new MediaService(api);
    const result = await service.downloadMedia('BL4bbUGG', outPath, { tableId: 'tbl1' });

    expect(requestMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/space/api/box/file/cdn_url_v2/',
      body: {
        files: [{ file_token: 'BL4bbUGG' }],
        extra: JSON.stringify({ tableId: 'tbl1' }),
      },
    });
    expect(downloadBinaryMock).toHaveBeenCalledWith(
      'https://internal-api-drive-stream-sg.larksuitecdn.com/space/api/box/stream/download/all/BL4bbUGG',
      outPath,
    );
    expect(result).toEqual({ path: outPath, bytes: 1024 });
  });

  it('downloadMedia falls back to /space/api/box/stream/download/all/<token> when cdn_url_v2 returns no URL', async () => {
    const { api, requestMock, downloadBinaryMock } = makeMockApi();
    const outPath = path.join(tmpDir, 'fallback.bin');

    requestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { code: 0, data: [] },
    });
    downloadBinaryMock.mockResolvedValueOnce({ path: outPath, bytes: 512 });

    const service = new MediaService(api);
    const result = await service.downloadMedia('tok/with space', outPath);

    expect(requestMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/space/api/box/file/cdn_url_v2/',
      body: {
        files: [{ file_token: 'tok/with space' }],
      },
    });
    expect(downloadBinaryMock).toHaveBeenCalledWith(
      '/space/api/box/stream/download/all/tok%2Fwith%20space',
      outPath,
    );
    expect(result).toEqual({ path: outPath, bytes: 512 });
  });

  it('downloadMedia falls back to stream download when cdn_url_v2 returns non-zero code', async () => {
    const { api, requestMock, downloadBinaryMock } = makeMockApi();
    const outPath = path.join(tmpDir, 'fallback-err.bin');

    requestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { code: 90002006, message: 'Cover No Exist', data: null },
    });
    downloadBinaryMock.mockResolvedValueOnce({ path: outPath, bytes: 256 });

    const service = new MediaService(api);
    const result = await service.downloadMedia('BL4bbUGG', outPath);

    expect(downloadBinaryMock).toHaveBeenCalledWith(
      '/space/api/box/stream/download/all/BL4bbUGG',
      outPath,
    );
    expect(result).toEqual({ path: outPath, bytes: 256 });
  });

  it('throws PlarkError when prepare, merge_block, or finish returns an API error', async () => {
    const filePath = path.join(tmpDir, 'doc.pdf');
    await fs.writeFile(filePath, Buffer.from('%PDF-1.4'));

    const { api, requestMock, uploadBinaryMock } = makeMockApi();
    requestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { code: 1001, message: 'prepare rejected' },
    });

    const service = new MediaService(api);
    await expect(service.uploadForBase('bascn1', filePath)).rejects.toBeInstanceOf(PlarkError);
    expect(uploadBinaryMock).not.toHaveBeenCalled();
  });
});
