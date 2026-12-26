import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ExitCode, PlarkError, UsageError } from '../core/errors.js';
import type { InternalApiClient } from '../transport/internal-api.js';

const UPLOAD_PREPARE_PATH = '/space/api/box/upload/prepare/';
const UPLOAD_MERGE_BLOCK_PATH = '/space/api/box/stream/upload/merge_block/';
const UPLOAD_FINISH_PATH = '/space/api/box/upload/finish/';
const CDN_URL_V2_PATH = '/space/api/box/file/cdn_url_v2/';
const STREAM_DOWNLOAD_PREFIX = '/space/api/box/stream/download/all/';

type UploadMountPoint = 'bitable_file' | 'docx_image';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

/** Result of uploading an attachment file to a Lark Base. */
export interface BaseMediaUploadResult {
  fileToken: string;
  name: string;
  size: number;
  mimeType: string;
}

/** Result of uploading an image/media asset to a Lark Docx document. */
export interface DocMediaUploadResult {
  mediaToken: string;
  name: string;
  size: number;
}

/** Result of downloading a Lark Box media asset to a local file. */
export interface MediaDownloadResult {
  path: string;
  bytes: number;
}

interface UploadPrepareResponse {
  code?: number;
  message?: string;
  data?: {
    upload_id?: string;
    block_size?: number;
    num_blocks?: number;
  };
}

interface UploadMergeBlockResponse {
  code?: number;
  message?: string;
  data?: {
    success_seq_list?: number[];
  };
}

interface UploadFinishResponse {
  code?: number;
  message?: string;
  data?: {
    file_token?: string;
    version?: string;
  };
}

interface CdnUrlV2Response {
  code?: number;
  message?: string;
  data?: Array<{
    file_token?: string;
    url?: string;
  }>;
}

function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

async function validateUploadFile(
  filePath: string,
): Promise<{ name: string; size: number; mimeType: string }> {
  if (!filePath.trim()) {
    throw new UsageError('File path is required.');
  }

  let stat;
  try {
    await fs.access(filePath, fsConstants.R_OK);
    stat = await fs.stat(filePath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new UsageError(`File "${filePath}" does not exist or is not readable: ${msg}`);
  }

  if (!stat.isFile()) {
    throw new UsageError(`Path "${filePath}" is not a regular file.`);
  }
  if (stat.size <= 0) {
    throw new UsageError(`File "${filePath}" is empty (0 bytes).`);
  }

  return {
    name: path.basename(filePath),
    size: stat.size,
    mimeType: inferMimeType(filePath),
  };
}

/** Uploads and downloads binary media assets using verified Lark Box internal endpoints. */
export class MediaService {
  constructor(private readonly api: InternalApiClient) {}

  private async uploadMedia(
    mountPoint: UploadMountPoint,
    mountNodeToken: string,
    filePath: string,
  ): Promise<BaseMediaUploadResult> {
    if (!mountNodeToken.trim()) {
      throw new UsageError('Target node token is required for media upload.');
    }

    const fileMeta = await validateUploadFile(filePath);

    const prepareRes = await this.api.request<UploadPrepareResponse>({
      method: 'POST',
      path: UPLOAD_PREPARE_PATH,
      body: {
        mount_point: mountPoint,
        mount_node_token: mountNodeToken,
        name: fileMeta.name,
        size: fileMeta.size,
        extra: { drive_route_token: mountNodeToken },
        size_checker: false,
      },
    });

    const uploadId = prepareRes.data?.data?.upload_id;
    const numBlocks = prepareRes.data?.data?.num_blocks ?? 1;
    if (prepareRes.data?.code !== 0 || !uploadId) {
      throw new PlarkError(
        `Media upload prepare failed for "${fileMeta.name}".`,
        'MEDIA_UPLOAD_ERROR',
        ExitCode.ERROR,
        prepareRes.data,
      );
    }

    let mergeRes: { data: UploadMergeBlockResponse };
    if (typeof (this.api as { uploadRawBinary?: unknown }).uploadRawBinary === 'function') {
      const fileBuf = await fs.readFile(filePath);
      let s1 = 1;
      let s2 = 0;
      for (let i = 0; i < fileBuf.length; i += 1) {
        s1 = (s1 + fileBuf[i]!) % 65521;
        s2 = (s2 + s1) % 65521;
      }
      const checksum = String(((s2 << 16) | s1) >>> 0);
      mergeRes = await this.api.uploadRawBinary<UploadMergeBlockResponse>(
        UPLOAD_MERGE_BLOCK_PATH,
        { upload_id: uploadId, mount_point: mountPoint },
        filePath,
        {
          'x-seq-list': '0',
          'x-block-origin-size': String(fileMeta.size),
          'x-block-list-checksum': checksum,
        },
      );
    } else {
      mergeRes = await this.api.uploadBinary<UploadMergeBlockResponse>(
        UPLOAD_MERGE_BLOCK_PATH,
        { upload_id: uploadId, mount_point: mountPoint },
        { name: 'file', filePath, contentType: fileMeta.mimeType },
      );
    }

    const mergeCode = mergeRes.data?.code;
    const hasSeqList = Array.isArray(mergeRes.data?.data?.success_seq_list);
    if ((mergeCode !== undefined && mergeCode !== 0) || (mergeCode === undefined && !hasSeqList)) {
      throw new PlarkError(
        `Media block upload failed for "${fileMeta.name}".`,
        'MEDIA_UPLOAD_ERROR',
        ExitCode.ERROR,
        mergeRes.data,
      );
    }

    const finishRes = await this.api.request<UploadFinishResponse>({
      method: 'POST',
      path: UPLOAD_FINISH_PATH,
      body: {
        upload_id: uploadId,
        num_blocks: numBlocks,
        mount_point: mountPoint,
        push_open_history_record: 0,
      },
    });

    const fileToken = finishRes.data?.data?.file_token;
    if (finishRes.data?.code !== 0 || !fileToken) {
      throw new PlarkError(
        `Media upload finish failed for "${fileMeta.name}".`,
        'MEDIA_UPLOAD_ERROR',
        ExitCode.ERROR,
        finishRes.data,
      );
    }

    return {
      fileToken,
      name: fileMeta.name,
      size: fileMeta.size,
      mimeType: fileMeta.mimeType,
    };
  }

  /** Uploads a local file as a Lark Base attachment (`mount_point = 'bitable_file'`). */
  async uploadForBase(baseToken: string, filePath: string): Promise<BaseMediaUploadResult> {
    return this.uploadMedia('bitable_file', baseToken, filePath);
  }

  /** Uploads a local image/media file for a Lark Docx document (`mount_point = 'docx_image'`). */
  async uploadForDoc(docToken: string, filePath: string): Promise<DocMediaUploadResult> {
    const uploaded = await this.uploadMedia('docx_image', docToken, filePath);
    return {
      mediaToken: uploaded.fileToken,
      name: uploaded.name,
      size: uploaded.size,
    };
  }

  /** Downloads a Lark Box media asset to `outPath` via `cdn_url_v2` with stream fallback. */
  async downloadMedia(
    mediaToken: string,
    outPath: string,
    extra?: Record<string, unknown>,
  ): Promise<MediaDownloadResult> {
    if (!mediaToken.trim()) {
      throw new UsageError('Media token is required for download.');
    }
    if (!outPath.trim()) {
      throw new UsageError('Output path is required for download.');
    }

    const cdnRes = await this.api.request<CdnUrlV2Response>({
      method: 'POST',
      path: CDN_URL_V2_PATH,
      body: {
        files: [{ file_token: mediaToken }],
        ...(extra ? { extra: JSON.stringify(extra) } : {}),
      },
    });

    const cdnUrl =
      cdnRes.data?.code === undefined || cdnRes.data.code === 0
        ? cdnRes.data?.data?.[0]?.url
        : undefined;

    if (cdnUrl) {
      return this.api.downloadBinary(cdnUrl, outPath);
    }

    const fallbackPath = `${STREAM_DOWNLOAD_PREFIX}${encodeURIComponent(mediaToken)}`;
    return this.api.downloadBinary(fallbackPath, outPath);
  }
}
