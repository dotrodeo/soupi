/**
 * Turns a user's AI features (meal ideas, the recipe importer's AI fallback) on
 * or off. No API route can do this, so AI use stays limited to people an admin
 * trusts. Run it against the environment's database, e.g. on compute:
 *
 *   docker exec soupi_prod_api npx ts-node scripts/set-ai-access.ts <email|user id> on|off
 *   docker exec soupi_prod_api npx ts-node scripts/set-ai-access.ts --list
 */
import prisma from '../prisma';

async function main() {
    const [who, state] = process.argv.slice(2);

    if (who === '--list') {
        const users = await prisma.user.findMany({
            orderBy: { email: 'asc' },
            select: { email: true, id: true },
            where: { aiEnabled: true, deletedAt: null },
        });
        console.log(users.length ? users.map((u) => `${u.email} (${u.id})`).join('\n') : 'nobody');
        return;
    }

    if (!who || (state !== 'on' && state !== 'off')) {
        console.error(
            'usage: set-ai-access.ts <email|user id> on|off   or   set-ai-access.ts --list',
        );
        process.exitCode = 1;
        return;
    }

    const users = await prisma.user.findMany({
        select: { email: true, id: true },
        where: {
            deletedAt: null,
            OR: [{ id: who }, { email: { equals: who, mode: 'insensitive' } }],
        },
    });
    if (users.length !== 1) {
        console.error(
            users.length
                ? `${who} matches ${users.length} users; use the user id`
                : `no user ${who}`,
        );
        process.exitCode = 1;
        return;
    }

    const user = await prisma.user.update({
        data: { aiEnabled: state === 'on' },
        select: { aiEnabled: true, email: true, id: true },
        where: { id: users[0].id },
    });
    console.log(`AI features ${user.aiEnabled ? 'on' : 'off'} for ${user.email} (${user.id})`);
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
