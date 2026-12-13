import sys
import json
import os
import argparse
from pathlib import Path

# Add the script's directory to Python path to find local modules
script_dir = Path(os.path.dirname(os.path.abspath(__file__)))
sys.path.append(str(script_dir))

import scraper
from ingredient_parser import parse_ingredient
from fractions import Fraction

def flat_amounts(amounts):
    """Amounts with each composite one ("1/2 cup plus 2 tablespoons", "2 lbs 4 oz")
    replaced by its parts, in order. A CompositeIngredientAmount has no quantity
    or unit of its own, so reading those used to fail the whole line."""
    flat = []
    for amount in amounts:
        parts = getattr(amount, "amounts", None)
        flat.extend(parts if parts is not None else [amount])
    return flat


def ingredient_to_dict(ingredient):
    def text_to_dict(text_obj):
        if text_obj is None:
            return None
        return {
            "text": text_obj.text,
            "confidence": text_obj.confidence,
            "starting_index": text_obj.starting_index
        }

    def amount_to_dict(amount_obj):
        if amount_obj is None:
            return None
        # Convert quantity and quantity_max to float if they are Fraction objects

        def to_float(val):
            if isinstance(val, Fraction):
                return float(val)
            try:
                # Try to parse string like "Fraction(3, 2)"
                if isinstance(val, str) and val.startswith("Fraction"):
                    nums = val.strip("Fraction()").split(",")
                    return float(Fraction(int(nums[0]), int(nums[1])))
            except Exception:
                pass
            return val

        return {
            "quantity": to_float(amount_obj.quantity),
            "quantity_max": to_float(amount_obj.quantity_max),
            "unit": str(amount_obj.unit),
            "text": amount_obj.text,
            "confidence": amount_obj.confidence,
            "starting_index": amount_obj.starting_index,
            "APPROXIMATE": amount_obj.APPROXIMATE,
            "SINGULAR": amount_obj.SINGULAR,
            "RANGE": amount_obj.RANGE,
            "MULTIPLIER": amount_obj.MULTIPLIER,
            "PREPARED_INGREDIENT": amount_obj.PREPARED_INGREDIENT
        }

    return {
        "name": [text_to_dict(n) for n in ingredient.name],
        "size": text_to_dict(ingredient.size),  # <-- convert size properly
        "amount": [amount_to_dict(a) for a in flat_amounts(ingredient.amount)],
        "preparation": text_to_dict(ingredient.preparation),  # already handled
        "comment": text_to_dict(ingredient.comment),
        "purpose": text_to_dict(ingredient.purpose),
        "foundation_foods": [text_to_dict(n) for n in ingredient.foundation_foods],
        "sentence": ingredient.sentence
    }


def parse_ingredients(raw_ingredients):
    """Parse raw ingredient strings into JSON-ready dicts, one per line, in order.

    A line the parser can't read becomes {"sentence", "error"} instead of
    failing the whole batch, so the other lines still get parsed.
    """
    parsed = []

    for raw_ingredient in raw_ingredients:
        try:
            parsed.append(ingredient_to_dict(parse_ingredient(raw_ingredient)))
        except Exception as e:
            print(f"Error parsing ingredient '{raw_ingredient}': {e}", file=sys.stderr)
            parsed.append({
                "sentence": raw_ingredient,
                "error": str(e)
            })

    return parsed

def main():
    
    # CLI usage
    # -f, --file <file> : A file containing a list of ingredient strings (one per line)
    # -u, --url <url>   : A URL of a recipe page to scrape and parse
    # -s, --sentence <sentence> : A single ingredient sentence to parse
    parser = argparse.ArgumentParser(description="Parse ingredient sentences.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("-f", "--file", type=str, help="File with ingredient strings (one per line)")
    group.add_argument("-u", "--url", type=str, help="URL of a recipe page to scrape and parse")
    group.add_argument("-s", "--sentence", type=str, help="Single ingredient sentence to parse")
    group.add_argument("-j", "--json", type=str, help="JSON file with ingredient strings")

    args = parser.parse_args()
    ingredients = None
    
    if args.file:
        try:
            with open(args.file, 'r') as f:
                ingredients = [line.strip() for line in f if line.strip()]
        except Exception as e:
            print(json.dumps({
                'error': f'Failed to read file: {e}'
            }))
            sys.exit(1)
    elif args.sentence:
        ingredients = [args.sentence.strip()]
    elif args.url:
        url = args.url.strip()
        # Scrape recipe
        recipe_data = scraper.RecipeScraper().scrape_recipe(url)
        if 'error' in recipe_data:
            print(json.dumps(recipe_data))
            sys.exit(1)
        if recipe_data.get('ingredients'):
            ingredients = recipe_data['ingredients']
    elif args.json:
        ingredients = json.loads(args.json)
    
    if args.url and not ingredients:
        print(json.dumps({'error': 'No ingredients found on page'}))
        sys.exit(1)

    # No lines (a recipe without ingredients) is an empty list, not an error.
    print(json.dumps(parse_ingredients(ingredients or []), indent=2))

if __name__ == '__main__':
    main()