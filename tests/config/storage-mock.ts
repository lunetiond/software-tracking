
import type { ConfigStorage } from '../../src/core/contracts.ts';

export interface MemoryStorage extends ConfigStorage {
    readonly data: Map<string, string>;
    readonly writes: number;
}

export function createMemoryStorage(initial: Record<string, string> = {}): MemoryStorage {
    const data = new Map<string, string>(Object.entries(initial));
    let writes = 0;

    const storage: MemoryStorage = {
        data,
        get writes(): number {
            return writes;
        },
        getItem(key: string): string | null {
            const value = data.get(key);
            return value === undefined ? null : value;
        },
        setItem(key: string, value: string): void {
            data.set(key, value);
            writes += 1;
        },
        removeItem(key: string): void {
            data.delete(key);
        },
    };

    return storage;
}

export function createFailingStorage(): ConfigStorage {
    return {
        getItem(): string | null {
            return null;
        },
        setItem(): void {
            throw new Error('storage penuh');
        },
        removeItem(): void {
            throw new Error('storage penuh');
        },
    };
}
