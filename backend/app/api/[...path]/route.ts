import { handleRequest } from '../../../../server/host.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export { handleRequest as GET, handleRequest as POST };
