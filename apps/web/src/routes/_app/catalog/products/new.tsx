import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ProductCreatePage } from '../../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/products/new')({ component: NewProductRoute });

function NewProductRoute() {
  const navigate = useNavigate();
  return (
    <ProductCreatePage
      onBack={() => void navigate({ to: '/catalog/products' })}
      onSaved={(id) => void navigate({ to: '/catalog/products/$id', params: { id }, replace: true })}
      onOpenProduct={(id) => void navigate({ to: '/catalog/products/$id', params: { id } })}
    />
  );
}
