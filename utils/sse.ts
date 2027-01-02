// sse.ts
import { Response } from 'express';

import { SSEMessageType } from './constants';

export const clientsByHousehold = new Map<number, Response[]>();

/** Whose stream each one is, to end it when they leave the household. */
const owners = new WeakMap<Response, string>();

export function addClient(householdId: number, res: Response, userId?: string) {
    if (userId) owners.set(res, userId);
    if (!clientsByHousehold.has(householdId)) clientsByHousehold.set(householdId, []);
    clientsByHousehold.get(householdId)!.push(res);

    res.on('close', () => {
        const arr = clientsByHousehold.get(householdId)!;
        const index = arr.indexOf(res);
        if (index !== -1) arr.splice(index, 1);
    });
}

export async function broadcast<T>(
    householdId: number,
    type: SSEMessageType,
    from: string,
    cb: () => Promise<T>,
) {
    const data = await cb();
    const message: BroadcastMessage = {
        data,
        from,
        type,
    };
    const clients = clientsByHousehold.get(householdId) ?? [];
    clients.forEach((res) => res.write(`data: ${JSON.stringify(message)}\n\n`));

    return data;
}

/** Ends a user's streams of a household they're no longer in. */
export function dropClients(householdId: number, userId: string) {
    const clients = clientsByHousehold.get(householdId) ?? [];
    clients.filter((res) => owners.get(res) === userId).forEach((res) => res.end());
}
