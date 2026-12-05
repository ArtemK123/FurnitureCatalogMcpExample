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

// Category, price, and availability stay out of this query. Pages are walked here, then filtered in process.
export const SEARCH_WITH_KEYWORD = `query ($q: String, $after: String) {
  products(first: 50, after: $after, query: $q) {
    pageInfo { hasNextPage endCursor }
    edges { node { ${PRODUCT_SELECTION} } }
  }
}`;

export const SEARCH_ALL = `query ($after: String) {
  products(first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node { ${PRODUCT_SELECTION} } }
  }
}`;

export const PRODUCT_BY_ID = `query ($id: ID!) {
  product(id: $id) { ${PRODUCT_SELECTION} }
}`;

export const PRODUCT_BY_HANDLE = `query ($handle: String!) {
  product(handle: $handle) { ${PRODUCT_SELECTION} }
}`;

export const CATALOG_QUERIES = [SEARCH_WITH_KEYWORD, SEARCH_ALL, PRODUCT_BY_ID, PRODUCT_BY_HANDLE];
