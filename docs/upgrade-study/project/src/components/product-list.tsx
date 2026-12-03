import { useIsFetching } from '@tanstack/react-query';
import { useAddToCart } from '../hooks/use-add-to-cart';
import { useProducts } from '../hooks/use-products';

export function ProductList() {
  const fetching = useIsFetching();
  const products = useProducts();
  const addToCart = useAddToCart();

  if (products.isLoading) {
    return <p>Загрузка…</p>;
  }
  return (
    <ul aria-busy={fetching > 0}>
      {products.data?.map((product) => (
        <li key={product.id}>
          {product.title}, {product.price} ₽
          <button onClick={() => addToCart.mutate(product.id)}>В корзину</button>
        </li>
      ))}
    </ul>
  );
}
