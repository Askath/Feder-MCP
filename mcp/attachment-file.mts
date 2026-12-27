import { constants, realpathSync, statSync } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import { readBoundedFile } from '../service/electron/storage/bounded-file.cjs';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function denied(): never {
  throw Error(
    'FILE_ACCESS_DENIED: File must be a regular, non-symlink file in a configured attachment root',
  );
}

export function attachmentRoots(value?: string): string[] {
  if (value === undefined) return [];
  return value.split(delimiter).map((root) => {
    // Fail closed on ambiguous, empty or missing configuration, without exposing a path.
    if (!isAbsolute(root))
      throw Error('Invalid FEDER_ATTACHMENT_ROOTS: use absolute directory paths');
    const canonical = realpathSync(root);
    if (!statSync(canonical).isDirectory())
      throw Error('Invalid FEDER_ATTACHMENT_ROOTS: use directories');
    return canonical;
  });
}

function confined(file: string, roots: string[]): boolean {
  return roots.some((root) => {
    const path = relative(root, file);
    return path !== '' && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
  });
}

export async function readAttachmentFile(file: string, roots: string[]): Promise<Buffer> {
  if (!isAbsolute(file) || !roots.length) denied();
  const path = resolve(file);
  if (path !== file || !confined(path, roots)) denied();
  try {
    if ((await realpath(path)) !== path) denied(); // Includes symlinked parent directories.
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const target = await handle.stat();
      const named = await lstat(path);
      // Reject races between checking the name and opening the descriptor.
      if (
        !target.isFile() ||
        !named.isFile() ||
        target.dev !== named.dev ||
        target.ino !== named.ino ||
        (await realpath(path)) !== path
      )
        denied();
      // Linux exposes the kernel's path for the actual open descriptor. Unlike
      // resolving the input name again, this catches a swapped symlinked parent
      // that was restored before the name checks. Fail closed if procfs is absent.
      const checkDescriptorPath = async () => {
        if (process.platform === 'linux' && (await readlink(`/proc/self/fd/${handle.fd}`)) !== path)
          denied();
      };
      await checkDescriptorPath();
      if (target.size > MAX_IMAGE_BYTES)
        throw Error('INVALID_IMAGE: Image exceeds the decoded 20 MiB limit');
      let bytes: Buffer;
      try {
        bytes = await readBoundedFile(handle, MAX_IMAGE_BYTES);
      } catch (error) {
        if (error instanceof Error && error.message === 'Invalid file size')
          throw Error('INVALID_IMAGE: Image exceeds the decoded 20 MiB limit');
        if (error instanceof Error && error.message === 'File size changed while reading')
          throw Error('INVALID_IMAGE: Image size changed while reading; retry with a stable file');
        throw error;
      }
      if (bytes.length !== target.size)
        throw Error('INVALID_IMAGE: Image size changed while reading; retry with a stable file');
      await checkDescriptorPath();
      return bytes;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('INVALID_IMAGE:')) throw error;
    denied();
  }
}
