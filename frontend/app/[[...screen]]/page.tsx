import { notFound } from 'next/navigation';
import { Workspace } from '../workspace';

const ROUTES = [
  '',
  'login',
  'signup',
  'chat',
  'invoices',
  'settings/providers',
  'settings/privacy',
];

export default async function Page({
  params,
}: {
  params: Promise<{ screen?: string[] }>;
}) {
  const screen = (await params).screen?.join('/') || '';
  if (!ROUTES.includes(screen)) notFound();
  return <Workspace screen={screen} />;
}
