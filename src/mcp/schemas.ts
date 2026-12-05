import { z } from "zod";

export const idField = z.string().min(1).optional().describe("Shopify product id, such as gid://shopify/Product/1");
export const handleField = z.string().min(1).optional().describe("Product handle from the catalog");
export const variantField = z
  .string()
  .min(1)
  .optional()
  .describe("Variant id from get_furniture, for example a wood finish");
export const quantityField = z
  .number()
  .int()
  .min(1)
  .max(99)
  .optional()
  .describe("How many to add, from 1 to 99. Default 1. The same line again increases the quantity");

export const idOrHandleMessage = "Pass a product id or a handle.";

export function withIdOrHandle<T extends z.ZodRawShape>(shape: T) {
  const objectSchema = z.object(shape);
  const refined = objectSchema.refine(
    (value) => {
      const record = value as { id?: string; handle?: string };
      return Boolean(record.id || record.handle);
    },
    { message: idOrHandleMessage },
  );
  Object.defineProperty(refined, "shape", {
    get() {
      return objectSchema.shape;
    },
  });
  return refined;
}

export const getFurnitureInput = withIdOrHandle({
  id: idField,
  handle: handleField,
});

export const projectRemoveInput = withIdOrHandle({
  id: idField,
  handle: handleField,
  variantId: variantField,
});

const optionOutput = z.object({
  name: z.string(),
  value: z.string(),
});

const projectLineOutput = z.object({
  id: z.string(),
  handle: z.string(),
  title: z.string(),
  variantId: z.string().nullable(),
  variantTitle: z.string().nullable(),
  options: z.array(optionOutput),
  quantity: z.number().int(),
  priceUsd: z.string(),
  lineUsd: z.string(),
  imageUrl: z.string().nullable(),
});

const accountFields = {
  userId: z.string(),
  login: z.string().nullable(),
};

export const findFurnitureOutput = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      handle: z.string(),
      title: z.string(),
      priceUsd: z.string(),
      currency: z.string(),
      available: z.boolean(),
      imageUrl: z.string().nullable(),
      reason: z.string(),
    }),
  ),
  total: z.number().int(),
  truncated: z.boolean(),
  withheld: z.boolean(),
});

export const getFurnitureOutput = z.object({
  id: z.string(),
  handle: z.string(),
  title: z.string(),
  description: z.string(),
  priceUsd: z.string(),
  currency: z.string(),
  imageUrl: z.string().nullable(),
  availableForSale: z.boolean(),
  variants: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      availableForSale: z.boolean(),
      priceUsd: z.string(),
      currency: z.string(),
      options: z.array(optionOutput),
    }),
  ),
});

export const projectAddOutput = z.object({
  ...accountFields,
  alreadyThere: z.boolean(),
  item: projectLineOutput,
});

export const projectRemoveOutput = z.object({
  ...accountFields,
  removed: projectLineOutput,
});

export const projectListOutput = z.object({
  ...accountFields,
  items: z.array(projectLineOutput),
});

export const projectTotalOutput = z.object({
  ...accountFields,
  currency: z.string(),
  amount: z.string(),
});
