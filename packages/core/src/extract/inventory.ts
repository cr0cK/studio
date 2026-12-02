import { z } from 'zod';

/**
 * `design/extract/inventory.json` (FND §6.1). The spec's item shape is `{ kind, raw, value, unit?,
 * fontFamily?, locations }`; the other optional fields carry what the art director needs and that
 * shape cannot: the name of a declaration, a text style's other properties, a component's
 * parameters.
 */
export const itemSchema = z.strictObject({
  kind: z.enum(['color', 'length', 'text-style', 'radius', 'component']),
  /** The expression as written, whitespace collapsed. */
  raw: z.string(),
  /**
   * `#rrggbbaa` for a color, a number for a length or a radius, the font size of a text style;
   * `null` when it cannot be resolved (always for a component).
   */
  value: z.union([z.string(), z.number(), z.null()]),
  unit: z.string().optional(),
  fontFamily: z.string().optional(),
  /**
   * Set on a declaration: a constant (`HerdrSpacing.space8`), a theme-tokens instance color
   * (`HerdrThemeTokens.dark.bg`), a CSS custom property, a component's class. A use has none.
   */
  name: z.string().optional(),
  fontWeight: z.number().optional(),
  height: z.number().optional(),
  letterSpacing: z.number().optional(),
  /** A text style's properties that were written and could not be resolved, with their expression. */
  unresolved: z.record(z.string(), z.string()).optional(),
  /** A component's constructor parameters, `key` left out. */
  params: z.array(z.string()).optional(),
  locations: z.array(z.string()),
});

export type InventoryItem = z.infer<typeof itemSchema>;

export const inventorySchema = z.strictObject({
  items: z.array(itemSchema),
  skipped: z.array(z.strictObject({ file: z.string(), reason: z.string() })),
});

export type Inventory = z.infer<typeof inventorySchema>;

/** An item before its location is added: identical items are merged, their locations kept. */
export type ItemDraft = Omit<InventoryItem, 'locations'>;

/** Collects items, merging those identical but for their location. */
export class ItemCollector {
  readonly items: InventoryItem[] = [];
  private readonly index = new Map<string, InventoryItem>();

  add(draft: ItemDraft, location: string): void {
    const key = JSON.stringify(draft);
    const known = this.index.get(key);
    if (known) known.locations.push(location);
    else {
      const item: InventoryItem = { ...draft, locations: [location] };
      this.index.set(key, item);
      this.items.push(item);
    }
  }

  /** Adds another collector's items, locations included. */
  merge(other: ItemCollector): void {
    for (const { locations, ...draft } of other.items) {
      for (const location of locations) this.add(draft, location);
    }
  }
}
