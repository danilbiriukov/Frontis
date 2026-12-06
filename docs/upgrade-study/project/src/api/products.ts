export interface Product {
  id: number;
  title: string;
  price: number;
}

export async function fetchProducts(): Promise<Product[]> {
  const response = await fetch('/api/products');
  return response.json();
}

export async function addToCart(id: number): Promise<void> {
  await fetch('/api/cart', { method: 'POST', body: JSON.stringify({ id }) });
}
