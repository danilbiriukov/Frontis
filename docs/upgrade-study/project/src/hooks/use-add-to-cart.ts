import { useMutation, useQueryClient } from '@tanstack/react-query';
import { addToCart } from '../api/products';

export function useAddToCart() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: addToCart,
    onSuccess: () => client.invalidateQueries({ queryKey: ['cart'] }),
  });
}
