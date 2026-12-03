import { dehydrate, QueryClient } from '@tanstack/react-query';
import { fetchProducts } from './api/products';

export async function prefetchCatalog() {
  const client = new QueryClient();
  await client.prefetchQuery(['products'], fetchProducts);
  return dehydrate(client);
}
