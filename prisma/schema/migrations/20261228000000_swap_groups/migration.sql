-- AlterTable
ALTER TABLE "Recipe" ADD COLUMN     "noSwaps" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "SwapGroup" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "items" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "householdId" INTEGER NOT NULL,

    CONSTRAINT "SwapGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SwapGroup_householdId_idx" ON "SwapGroup"("householdId");

-- AddForeignKey
ALTER TABLE "SwapGroup" ADD CONSTRAINT "SwapGroup_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Give existing households the groups new ones start with (DEFAULT_SWAP_GROUPS in
-- utils/constants.ts). They can edit or delete them.
INSERT INTO "SwapGroup" ("householdId", "name", "items", "updatedAt")
SELECT h."id", g."name", g."items", CURRENT_TIMESTAMP
FROM "Household" h
CROSS JOIN (VALUES
    ('neutral oils', ARRAY['vegetable oil', 'canola oil', 'neutral oil', 'avocado oil', 'grapeseed oil', 'sunflower oil', 'safflower oil', 'corn oil', 'light olive oil', 'peanut oil']),
    ('chicken broth and stock', ARRAY['chicken broth', 'chicken stock', 'chicken bone broth']),
    ('cooking onions', ARRAY['onion', 'yellow onion', 'white onion', 'sweet onion'])
) AS g("name", "items")
WHERE h."deletedAt" IS NULL;
