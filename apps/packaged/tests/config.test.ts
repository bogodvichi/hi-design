import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  PACKAGED_NAMESPACE_BASE_ROOT_ENV,
  resolvePackagedAmrProfile,
  resolvePackagedLegacyDataRoot,
  resolvePackagedNamespaceBaseRoot,
} from '../src/config.js';

describe('resolvePackagedNamespaceBaseRoot', () => {
  function stubPlatform(value: NodeJS.Platform): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (descriptor == null) throw new Error('process.platform descriptor is unavailable');
    Object.defineProperty(process, 'platform', { ...descriptor, value });
    return () => Object.defineProperty(process, 'platform', descriptor);
  }

  async function absent(candidate: string): Promise<boolean> {
    try {
      await stat(candidate);
      return false;
    } catch {
      return true;
    }
  }

  it('lets a historical handoff preserve the already-resolved namespace base root', async () => {
    const inheritedRoot = join('C:', 'tools-pack', 'runtime', 'namespaces');
    const bakedRoot = join('C:', 'Users', 'Nexu', 'AppData', 'Roaming', 'Hi Design Team', 'namespaces');

    expect(await resolvePackagedNamespaceBaseRoot(bakedRoot, join('C:', 'fallback'), {
      [PACKAGED_NAMESPACE_BASE_ROOT_ENV]: inheritedRoot,
    })).toBe(resolve(inheritedRoot));
  });

  it('falls back to the payload config and then Electron userData', async () => {
    const bakedRoot = join('C:', 'packaged', 'namespaces');
    const userDataRoot = join('C:', 'user-data');

    expect(await resolvePackagedNamespaceBaseRoot(bakedRoot, userDataRoot, {})).toBe(resolve(bakedRoot));
    expect(await resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {})).toBe(
      join(userDataRoot, 'namespaces'),
    );
  });

  it('prefers a writable preferred namespace root on Windows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-config-'));
    const preferredRoot = join(root, 'preferred');
    const userDataRoot = join(root, 'user-data');
    await mkdir(preferredRoot, { recursive: true });

    const restorePlatform = stubPlatform('win32');
    try {
      await expect(resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {}, {
        namespace: 'ns',
        preferredDataRoot: preferredRoot,
      })).resolves.toBe(join(resolve(preferredRoot), 'namespaces'));
      expect((await stat(join(preferredRoot, 'namespaces', 'ns'))).isDirectory()).toBe(true);
    } finally {
      restorePlatform();
      await rm(root, { force: true, recursive: true });
    }
  });

  it('falls back when the preferred namespace candidate is unusable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-config-'));
    const preferredRoot = join(root, 'preferred');
    const userDataRoot = join(root, 'user-data');
    await mkdir(join(preferredRoot, 'namespaces'), { recursive: true });
    await writeFile(join(preferredRoot, 'namespaces', 'ns'), '');

    const restorePlatform = stubPlatform('win32');
    try {
      await expect(resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {}, {
        namespace: 'ns',
        preferredDataRoot: preferredRoot,
      })).resolves.toBe(join(userDataRoot, 'namespaces'));
      expect((await stat(join(preferredRoot, 'namespaces', 'ns'))).isDirectory()).toBe(false);
    } finally {
      restorePlatform();
      await rm(root, { force: true, recursive: true });
    }
  });

  it('prefers a writable preferred namespace root even when an old namespace exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-config-'));
    const preferredRoot = join(root, 'preferred');
    const userDataRoot = join(root, 'user-data');
    const oldNamespaceRoot = join(userDataRoot, 'namespaces', 'ns');
    await mkdir(join(oldNamespaceRoot, 'data'), { recursive: true });
    await writeFile(join(oldNamespaceRoot, 'data', 'app.sqlite'), '');
    await mkdir(join(userDataRoot, 'namespaces', 'ns'), { recursive: true });

    const restorePlatform = stubPlatform('win32');
    try {
      await expect(resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {}, {
        namespace: 'ns',
        preferredDataRoot: preferredRoot,
      })).resolves.toBe(join(resolve(preferredRoot), 'namespaces'));
      expect((await stat(join(preferredRoot, 'namespaces', 'ns'))).isDirectory()).toBe(true);
    } finally {
      restorePlatform();
      await rm(root, { force: true, recursive: true });
    }
  });

  it('gives the explicit override precedence over preferred probing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-config-'));
    const preferredRoot = join(root, 'preferred');
    const userDataRoot = join(root, 'user-data');
    const explicitRoot = join(root, 'explicit');
    await mkdir(preferredRoot, { recursive: true });

    const restorePlatform = stubPlatform('win32');
    try {
      await expect(resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {
        [PACKAGED_NAMESPACE_BASE_ROOT_ENV]: explicitRoot,
      }, {
        namespace: 'ns',
        preferredDataRoot: preferredRoot,
      })).resolves.toBe(resolve(explicitRoot));
      expect(await absent(join(preferredRoot, 'namespaces', 'ns'))).toBe(true);
    } finally {
      restorePlatform();
      await rm(root, { force: true, recursive: true });
    }
  });

  it('does not probe preferred roots on non-Windows hosts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-config-'));
    const preferredRoot = join(root, 'preferred');
    const userDataRoot = join(root, 'user-data');
    await mkdir(preferredRoot, { recursive: true });
    const restorePlatform = stubPlatform('linux');

    try {
      await expect(resolvePackagedNamespaceBaseRoot(undefined, userDataRoot, {}, {
        namespace: 'ns',
        preferredDataRoot: preferredRoot,
      })).resolves.toBe(join(userDataRoot, 'namespaces'));
      expect(await absent(join(preferredRoot, 'namespaces', 'ns'))).toBe(true);
    } finally {
      restorePlatform();
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe('resolvePackagedLegacyDataRoot', () => {
  function baseOptions(root: string, namespace = 'ns') {
    return {
      namespace,
      namespaceBaseRoot: join(root, 'preferred', 'namespaces'),
      preferredDataRoot: join(root, 'preferred'),
      platform: 'win32' as NodeJS.Platform,
      userDataRoot: join(root, 'user-data'),
    };
  }

  it('uses the old user-directory namespace data as a one-shot migration source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-legacy-'));
    const legacyDataRoot = join(root, 'user-data', 'namespaces', 'ns', 'data');
    await mkdir(legacyDataRoot, { recursive: true });
    await writeFile(join(legacyDataRoot, 'app.sqlite'), '');

    try {
      await expect(resolvePackagedLegacyDataRoot(baseOptions(root))).resolves.toBe(legacyDataRoot);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('does not overwrite an already-activated preferred payload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-legacy-'));
    const legacyDataRoot = join(root, 'user-data', 'namespaces', 'ns', 'data');
    const activeDataRoot = join(root, 'preferred', 'namespaces', 'ns', 'data');
    await mkdir(legacyDataRoot, { recursive: true });
    await mkdir(activeDataRoot, { recursive: true });
    await writeFile(join(legacyDataRoot, 'app.sqlite'), '');
    await writeFile(join(activeDataRoot, 'app.sqlite'), '');

    try {
      await expect(resolvePackagedLegacyDataRoot(baseOptions(root))).resolves.toBeNull();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('stays disabled outside the preferred root and outside Windows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'od-packaged-legacy-'));
    const legacyDataRoot = join(root, 'user-data', 'namespaces', 'ns', 'data');
    await mkdir(legacyDataRoot, { recursive: true });
    await writeFile(join(legacyDataRoot, 'app.sqlite'), '');

    try {
      await expect(resolvePackagedLegacyDataRoot({
        ...baseOptions(root),
        namespaceBaseRoot: join(root, 'user-data', 'namespaces'),
      })).resolves.toBeNull();
      await expect(resolvePackagedLegacyDataRoot({
        ...baseOptions(root),
        platform: 'darwin' as NodeJS.Platform,
      })).resolves.toBeNull();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe('resolvePackagedAmrProfile', () => {
  it('accepts a whitespace-trimmed feature-test profile', () => {
    expect(resolvePackagedAmrProfile(' feature-test ')).toBe('feature-test');
  });

  it('maps empty values to null', () => {
    expect(resolvePackagedAmrProfile(undefined)).toBeNull();
    expect(resolvePackagedAmrProfile('   ')).toBeNull();
  });

  it('rejects unsupported profiles', () => {
    expect(() => resolvePackagedAmrProfile('staging')).toThrow(
      'unsupported packaged AMR profile; expected prod, test, feature-test, or local: staging',
    );
  });
});
