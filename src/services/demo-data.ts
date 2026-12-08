// The sample kitchen every demo household starts with (services/demo.ts). Written
// so the app has something to show on each screen: some recipes can be made from
// the pantry and some can't, a few items are low or on the list, and the plan has
// the next few days filled in.

export interface DemoIngredient {
    /** The pantry item name it matches (the parsed item). */
    item: string;
    optional?: boolean;
    sentence: string;
}

export interface DemoMeal {
    items: { name: string; optional?: boolean }[];
    name: string;
}

export interface DemoPantryItem {
    category: string;
    favorite?: boolean;
    name: string;
    quantity?: string;
    stock: DemoStock;
}

export interface DemoRecipe {
    cookTime?: string;
    ingredients: DemoIngredient[];
    instructions: string[];
    name: string;
    notes?: string;
    prepTime?: string;
    rating?: number;
    servings?: string;
    tags: string[];
    timesMade?: number;
}

/** in: in stock; low: in stock but running low; out: not in stock; list: out and on
 *  the shopping list. */
export type DemoStock = 'in' | 'list' | 'low' | 'out';

/** Ingredients the household always has and doesn't track ("always have" links). */
export const DEMO_ALWAYS_HAVE = ['salt', 'black pepper', 'water', 'olive oil'];

export const DEMO_PANTRY: DemoPantryItem[] = [
    { category: 'Produce', name: 'yellow onions', quantity: '3', stock: 'in' },
    { category: 'Produce', name: 'garlic', stock: 'in' },
    { category: 'Produce', name: 'lemons', quantity: '2', stock: 'in' },
    { category: 'Produce', name: 'limes', stock: 'list' },
    { category: 'Produce', name: 'baby spinach', stock: 'low' },
    { category: 'Produce', name: 'cherry tomatoes', stock: 'in' },
    { category: 'Produce', name: 'sweet potatoes', quantity: '2', stock: 'in' },
    { category: 'Produce', name: 'avocados', stock: 'list' },
    { category: 'Produce', name: 'cilantro', stock: 'out' },
    { category: 'Produce', name: 'fresh ginger', stock: 'in' },
    { category: 'Produce', name: 'scallions', stock: 'low' },
    { category: 'Produce', name: 'bell peppers', quantity: '2', stock: 'in' },
    { category: 'Produce', name: 'bananas', stock: 'list' },
    { category: 'Bakery', name: 'sourdough bread', stock: 'in' },
    { category: 'Bakery', name: 'flour tortillas', stock: 'low' },
    { category: 'Meat & Seafood', name: 'chicken thighs', quantity: '1.5 lb', stock: 'in' },
    { category: 'Meat & Seafood', name: 'ground beef', stock: 'out' },
    { category: 'Meat & Seafood', name: 'salmon fillets', stock: 'list' },
    { category: 'Dairy', favorite: true, name: 'eggs', quantity: '10', stock: 'in' },
    { category: 'Dairy', name: 'butter', stock: 'in' },
    { category: 'Dairy', name: 'milk', stock: 'low' },
    { category: 'Dairy', name: 'parmesan', stock: 'in' },
    { category: 'Dairy', name: 'cheddar', stock: 'in' },
    { category: 'Dairy', name: 'greek yogurt', stock: 'list' },
    { category: 'Dairy', name: 'feta', stock: 'out' },
    { category: 'Pasta, Rice & Grains', name: 'spaghetti', stock: 'in' },
    { category: 'Pasta, Rice & Grains', favorite: true, name: 'jasmine rice', stock: 'in' },
    { category: 'Pasta, Rice & Grains', name: 'rolled oats', stock: 'in' },
    { category: 'Canned Goods', name: 'black beans', quantity: '2 cans', stock: 'in' },
    { category: 'Canned Goods', name: 'chickpeas', stock: 'in' },
    { category: 'Canned Goods', name: 'crushed tomatoes', stock: 'in' },
    { category: 'Canned Goods', name: 'coconut milk', stock: 'low' },
    { category: 'Canned Goods', name: 'chicken broth', stock: 'in' },
    { category: 'Condiments & Spices', name: 'soy sauce', stock: 'in' },
    { category: 'Condiments & Spices', name: 'cumin', stock: 'in' },
    { category: 'Condiments & Spices', name: 'smoked paprika', stock: 'in' },
    { category: 'Condiments & Spices', name: 'red pepper flakes', stock: 'in' },
    { category: 'Condiments & Spices', name: 'curry powder', stock: 'in' },
    { category: 'Condiments & Spices', name: 'honey', stock: 'in' },
    { category: 'Condiments & Spices', name: 'dijon mustard', stock: 'low' },
    { category: 'Condiments & Spices', name: 'sesame oil', stock: 'in' },
    { category: 'Baking', name: 'brown sugar', stock: 'in' },
    { category: 'Baking', name: 'baking powder', stock: 'in' },
    { category: 'Baking', name: 'vanilla extract', stock: 'in' },
    { category: 'Frozen', name: 'frozen peas', stock: 'in' },
    { category: 'Beverages', favorite: true, name: 'coffee beans', stock: 'list' },
    { category: 'Cleaning Supplies', name: 'dish soap', stock: 'list' },
    { category: 'Household', name: 'paper towels', stock: 'in' },
];

export const DEMO_RECIPES: DemoRecipe[] = [
    {
        cookTime: '35 min',
        ingredients: [
            { item: 'chicken thighs', sentence: '1.5 lb boneless chicken thighs' },
            { item: 'soy sauce', sentence: '1/4 cup soy sauce' },
            { item: 'honey', sentence: '3 tbsp honey' },
            { item: 'garlic', sentence: '4 cloves garlic, grated' },
            { item: 'fresh ginger', sentence: '1 tbsp grated fresh ginger' },
            { item: 'sesame oil', sentence: '1 tsp sesame oil' },
            { item: 'jasmine rice', sentence: '1.5 cups jasmine rice' },
            { item: 'scallions', optional: true, sentence: '2 scallions, sliced, optional' },
        ],
        instructions: [
            'Whisk the soy sauce, honey, garlic, ginger and sesame oil together.',
            'Toss the chicken in half of the sauce and let it sit while the rice cooks.',
            'Sear the chicken in a hot pan, 5 to 6 minutes a side, until browned and cooked through.',
            'Pour in the rest of the sauce and simmer until it turns sticky, about 2 minutes.',
            'Slice and serve over the rice, with scallions on top.',
        ],
        name: 'honey garlic chicken',
        notes: 'doubles well for lunches.',
        prepTime: '10 min',
        rating: 5,
        servings: '4',
        tags: ['dinner', 'easy'],
        timesMade: 7,
    },
    {
        cookTime: '20 min',
        ingredients: [
            { item: 'spaghetti', sentence: '12 oz spaghetti' },
            { item: 'garlic', sentence: '6 cloves garlic, thinly sliced' },
            { item: 'olive oil', sentence: '1/3 cup olive oil' },
            { item: 'red pepper flakes', sentence: '1/2 tsp red pepper flakes' },
            { item: 'lemons', sentence: '1 lemon, zested and juiced' },
            { item: 'parmesan', sentence: '1/2 cup grated parmesan' },
            { item: 'baby spinach', optional: true, sentence: '2 handfuls baby spinach, optional' },
        ],
        instructions: [
            'Boil the spaghetti in well-salted water until just shy of done. Save a cup of the water.',
            'Meanwhile, warm the olive oil and garlic over low heat until the garlic is pale gold.',
            'Add the pepper flakes and lemon zest, then the drained pasta and a splash of pasta water.',
            'Toss with the lemon juice, parmesan and spinach until glossy.',
        ],
        name: 'lemony garlic spaghetti',
        prepTime: '5 min',
        rating: 4,
        servings: '3',
        tags: ['dinner', 'quick', 'vegetarian'],
        timesMade: 4,
    },
    {
        cookTime: '30 min',
        ingredients: [
            { item: 'chickpeas', sentence: '1 can chickpeas, drained' },
            { item: 'coconut milk', sentence: '1 can coconut milk' },
            { item: 'crushed tomatoes', sentence: '1 cup crushed tomatoes' },
            { item: 'yellow onions', sentence: '1 yellow onion, diced' },
            { item: 'garlic', sentence: '3 cloves garlic, minced' },
            { item: 'fresh ginger', sentence: '1 tbsp grated fresh ginger' },
            { item: 'curry powder', sentence: '2 tbsp curry powder' },
            { item: 'baby spinach', sentence: '3 cups baby spinach' },
            { item: 'jasmine rice', sentence: '1 cup jasmine rice' },
            { item: 'cilantro', optional: true, sentence: 'cilantro, to serve, optional' },
        ],
        instructions: [
            'Soften the onion in a little oil, then add the garlic, ginger and curry powder for a minute.',
            'Stir in the tomatoes, coconut milk and chickpeas and simmer for 15 minutes.',
            'Wilt in the spinach and season to taste.',
            'Serve over rice with cilantro.',
        ],
        name: 'chickpea coconut curry',
        prepTime: '10 min',
        rating: 5,
        servings: '4',
        tags: ['dinner', 'vegetarian'],
        timesMade: 3,
    },
    {
        cookTime: '25 min',
        ingredients: [
            { item: 'sweet potatoes', sentence: '2 sweet potatoes, cubed' },
            { item: 'black beans', sentence: '1 can black beans, rinsed' },
            { item: 'flour tortillas', sentence: '8 small flour tortillas' },
            { item: 'cumin', sentence: '1 tsp cumin' },
            { item: 'smoked paprika', sentence: '1 tsp smoked paprika' },
            { item: 'limes', sentence: '1 lime' },
            { item: 'avocados', sentence: '1 avocado, sliced' },
            { item: 'cilantro', optional: true, sentence: 'cilantro, optional' },
        ],
        instructions: [
            'Roast the sweet potatoes with oil, cumin, paprika and salt at 425°F for 25 minutes.',
            'Warm the black beans with a squeeze of lime.',
            'Fill warm tortillas with potatoes, beans and avocado, and finish with lime and cilantro.',
        ],
        name: 'sweet potato black bean tacos',
        prepTime: '10 min',
        rating: 4,
        servings: '4',
        tags: ['dinner', 'vegetarian'],
        timesMade: 2,
    },
    {
        cookTime: '15 min',
        ingredients: [
            { item: 'salmon fillets', sentence: '4 salmon fillets' },
            { item: 'dijon mustard', sentence: '2 tbsp dijon mustard' },
            { item: 'honey', sentence: '1 tbsp honey' },
            { item: 'lemons', sentence: '1 lemon, sliced' },
            { item: 'garlic', sentence: '2 cloves garlic, minced' },
        ],
        instructions: [
            'Heat the oven to 400°F and line a sheet pan.',
            'Stir the mustard, honey and garlic together and spread it over the salmon.',
            'Top with lemon slices and roast for 12 to 15 minutes.',
        ],
        name: 'sheet pan dijon salmon',
        prepTime: '5 min',
        rating: 4,
        servings: '4',
        tags: ['dinner', 'quick'],
        timesMade: 5,
    },
    {
        cookTime: '10 min',
        ingredients: [
            { item: 'eggs', sentence: '4 eggs' },
            { item: 'sourdough bread', sentence: '2 thick slices sourdough' },
            { item: 'cherry tomatoes', sentence: '1 cup cherry tomatoes, halved' },
            { item: 'butter', sentence: '1 tbsp butter' },
            { item: 'feta', optional: true, sentence: 'crumbled feta, optional' },
        ],
        instructions: [
            'Toast the sourdough.',
            'Blister the tomatoes in a hot pan with a little oil, then push them to the side.',
            'Melt the butter and soft-scramble the eggs over low heat.',
            'Pile the eggs and tomatoes on the toast and crumble feta over the top.',
        ],
        name: 'tomato scrambled egg toast',
        prepTime: '5 min',
        rating: 3,
        servings: '2',
        tags: ['breakfast', 'quick', 'vegetarian'],
        timesMade: 9,
    },
    {
        cookTime: '45 min',
        ingredients: [
            { item: 'rolled oats', sentence: '2 cups rolled oats' },
            { item: 'milk', sentence: '1.5 cups milk' },
            { item: 'eggs', sentence: '1 egg' },
            { item: 'bananas', sentence: '2 ripe bananas, mashed' },
            { item: 'brown sugar', sentence: '1/4 cup brown sugar' },
            { item: 'baking powder', sentence: '1 tsp baking powder' },
            { item: 'vanilla extract', sentence: '1 tsp vanilla extract' },
            { item: 'butter', sentence: '2 tbsp melted butter' },
        ],
        instructions: [
            'Heat the oven to 350°F and butter an 8-inch baking dish.',
            'Mix the oats, sugar, baking powder and a pinch of salt.',
            'Whisk the milk, egg, banana, vanilla and butter, then stir into the oats.',
            'Bake for 40 to 45 minutes, until set and golden.',
        ],
        name: 'banana baked oatmeal',
        notes: 'reheats well all week.',
        prepTime: '10 min',
        rating: 4,
        servings: '6',
        tags: ['breakfast', 'brunch'],
        timesMade: 3,
    },
    {
        cookTime: '20 min',
        ingredients: [
            { item: 'jasmine rice', sentence: '3 cups cooked jasmine rice, a day old' },
            { item: 'eggs', sentence: '2 eggs' },
            { item: 'frozen peas', sentence: '1 cup frozen peas' },
            { item: 'scallions', sentence: '3 scallions, sliced' },
            { item: 'soy sauce', sentence: '2 tbsp soy sauce' },
            { item: 'sesame oil', sentence: '1 tsp sesame oil' },
            { item: 'garlic', sentence: '2 cloves garlic, minced' },
        ],
        instructions: [
            'Scramble the eggs in a hot wok and set them aside.',
            'Fry the garlic and scallion whites for 30 seconds, then add the rice and press it flat to crisp.',
            'Add the peas, soy sauce and eggs and toss until hot.',
            'Finish with sesame oil and the scallion greens.',
        ],
        name: 'weeknight fried rice',
        prepTime: '5 min',
        rating: 5,
        servings: '3',
        tags: ['dinner', 'quick', 'easy'],
        timesMade: 6,
    },
];

/** Planned meals that aren't recipes. */
export const DEMO_MEALS: DemoMeal[] = [
    {
        items: [{ name: 'greek yogurt' }, { name: 'bananas' }, { name: 'honey', optional: true }],
        name: 'yogurt bowls',
    },
    {
        items: [{ name: 'sourdough bread' }, { name: 'cheddar' }, { name: 'butter' }],
        name: 'grilled cheese',
    },
];

/** What's on the plan, by days from today (null: "any time"). */
export const DEMO_PLAN: { day: null | number; meals?: string[]; recipes?: string[] }[] = [
    { day: 0, recipes: ['honey garlic chicken'] },
    { day: 1, meals: ['yogurt bowls'], recipes: ['chickpea coconut curry'] },
    { day: 2, recipes: ['sheet pan dijon salmon'] },
    { day: 4, recipes: ['sweet potato black bean tacos'] },
    { day: null, meals: ['grilled cheese'], recipes: ['banana baked oatmeal'] },
];
