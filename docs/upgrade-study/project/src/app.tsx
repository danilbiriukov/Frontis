import {
  Hydrate,
  QueryClientProvider,
  type DehydratedState,
} from '@tanstack/react-query';
import { queryClient } from './api/client';
import { ProductList } from './components/product-list';

export function App({ state }: { state: DehydratedState }) {
  return (
    <QueryClientProvider client={queryClient}>
      <Hydrate state={state}>
        <ProductList />
      </Hydrate>
    </QueryClientProvider>
  );
}
