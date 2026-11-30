import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ProductEditorPage } from '../../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/products/$id')({ component: ProductRoute });

function ProductRoute() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  return (
    <ProductEditorPage key={id} id={id} onBack={() => void navigate({ to: '/catalog/products' })} />
  );
}
