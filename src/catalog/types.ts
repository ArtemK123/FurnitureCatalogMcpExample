export type VariantOption = {
  name: string;
  value: string;
};

export type CatalogVariant = {
  id: string;
  title: string;
  availableForSale: boolean;
  currency: string;
  priceCents: number;
  options: VariantOption[];
};

export type CatalogProduct = {
  id: string;
  handle: string;
  title: string;
  description: string;
  productType: string;
  tags: string[];
  availableForSale: boolean;
  currency: string;
  priceCents: number;
  imageUrl: string | null;
  variants: CatalogVariant[];
};

export type CatalogSearchPage = {
  products: CatalogProduct[];
  hasNextPage: boolean;
  endCursor: string | null;
};

export interface Catalog {
  search(keyword?: string, after?: string): Promise<CatalogSearchPage>;
  getById(id: string): Promise<CatalogProduct | null>;
  getByHandle(handle: string): Promise<CatalogProduct | null>;
}
