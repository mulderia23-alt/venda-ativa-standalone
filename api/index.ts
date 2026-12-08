// Entrada da API do painel na Vercel: /api/* (exceto /api/webhooks/*).
import { handleDashboardApi } from '../server/routes.js';

export default async function handler(req: any, res: any): Promise<void> {
  await handleDashboardApi(req, res);
}
