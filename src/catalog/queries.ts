// I only read products. The mock shop also has a cart and a checkout, and I leave both alone.
export const PRODUCT_SELECTION = `
  id
  handle
  title
  description
  productType
  tags
  availableForSale
  priceRange { minVariantPrice { amount currencyCode } }
  featuredImage { url }
  variants(first: 20) {
    edges {
      node {
        id
        title
        availableForSale
        price { amount currencyCode }
        selectedOptions { name value }
      }
    }
  }
`;

export const SEARCH_WITH_KEYWORD = `query ($q: String) {
  products(first: 50, query: $q) { edges { node { ${PRODUCT_SELECTION} } } }
}`;

export const SEARCH_ALL = `query {
  products(first: 50) { edges { node { ${PRODUCT_SELECTION} } } }
}`;

export const PRODUCT_BY_ID = `query ($id: ID!) {
  product(id: $id) { ${PRODUCT_SELECTION} }
}`;

export const PRODUCT_BY_HANDLE = `query ($handle: String!) {
  product(handle: $handle) { ${PRODUCT_SELECTION} }
}`;

export const CATALOG_QUERIES = [SEARCH_WITH_KEYWORD, SEARCH_ALL, PRODUCT_BY_ID, PRODUCT_BY_HANDLE];
