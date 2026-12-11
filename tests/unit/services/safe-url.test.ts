import { describe, expect, it } from 'vitest';

import { isPrivateAddress, isSafeUrl } from '../../../src/services/import/safe-url';

describe('isPrivateAddress()', () => {
    it.each([
        '127.0.0.1',
        '10.1.2.3',
        '172.18.0.2',
        '192.168.1.20',
        '169.254.169.254',
        '100.64.0.1',
        '0.0.0.0',
        '::1',
        '::',
        'fd00::1',
        'fe80::1',
        '::ffff:127.0.0.1',
        '::ffff:192.168.0.1',
        'not an ip',
    ])('treats %s as private', (address) => {
        expect(isPrivateAddress(address)).toBe(true);
    });

    it.each(['93.184.215.14', '8.8.8.8', '172.32.0.1', '2606:4700::6810:84e5'])(
        'treats %s as public',
        (address) => {
            expect(isPrivateAddress(address)).toBe(false);
        },
    );
});

describe('isSafeUrl()', () => {
    const lookup = (addresses: Record<string, string[]>) => async (host: string) => {
        if (!addresses[host]) throw new Error('ENOTFOUND');
        return addresses[host];
    };

    it('allows http(s) URLs whose host resolves to public addresses', async () => {
        const dns = lookup({ 'example.com': ['93.184.215.14'] });
        await expect(isSafeUrl('https://example.com/toast', dns)).resolves.toBe(true);
        await expect(isSafeUrl('http://example.com/toast', dns)).resolves.toBe(true);
    });

    it('refuses other schemes', async () => {
        const dns = lookup({ 'example.com': ['93.184.215.14'] });
        for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'javascript:alert(1)']) {
            await expect(isSafeUrl(url, dns)).resolves.toBe(false);
        }
    });

    it('refuses a host with any private address, or none', async () => {
        const dns = lookup({
            'mixed.example': ['93.184.215.14', '10.0.0.5'],
            'rebind.example': ['127.0.0.1'],
        });
        await expect(isSafeUrl('https://mixed.example/', dns)).resolves.toBe(false);
        await expect(isSafeUrl('https://rebind.example/', dns)).resolves.toBe(false);
        await expect(isSafeUrl('https://missing.example/', dns)).resolves.toBe(false);
    });

    it('checks IP literals, IPv6 included, without a lookup', async () => {
        await expect(isSafeUrl('http://127.0.0.1:3000/')).resolves.toBe(false);
        await expect(isSafeUrl('http://[::1]/')).resolves.toBe(false);
        await expect(isSafeUrl('http://8.8.8.8/')).resolves.toBe(true);
    });

    it('refuses what is not a URL', async () => {
        await expect(isSafeUrl('not a url')).resolves.toBe(false);
    });
});
