import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ProductsPage } from '../../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/products/')({ component: ProductsRoute });

function ProductsRoute() {
  const navigate = useNavigate();
  return (
    <ProductsPage
      onCreate={() => void navigate({ to: '/catalog/products/new' })}
      onOpen={(id) => void navigate({ to: '/catalog/products/$id', params: { id } })}
    />
  );
}
