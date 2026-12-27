import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

test('oversized employee storage: lossless codec and transactional repository', () => {
    const result = execFileSync(process.execPath, [
        '--test', resolve('scripts/test-employee-fingerprint-packing.mjs')
    ], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    expect(result).toMatch(/fail 0/);
}, 30000);
