import { matchPath } from 'react-router-dom';

export const APP_TITLE = 'Faculty Management System';

export interface RouteMeta {
  path: string;
  title: string;
  headerLabel: string;
}

export const ROUTE_META: RouteMeta[] = [
  { path: '/login', title: 'Sign In', headerLabel: 'Sign In' },
  { path: '/signup', title: 'Faculty Registration', headerLabel: 'Faculty Registration' },
  { path: '/dashboard', title: 'Dashboard', headerLabel: 'Dashboard' },
  { path: '/leave', title: 'Leave Management', headerLabel: 'Leave Management' },
  { path: '/products', title: 'Product Requests', headerLabel: 'Product Requests' },
  { path: '/admin/approvals', title: 'Faculty Approvals', headerLabel: 'Faculty Approvals' },
  { path: '/admin/product-reviews', title: 'Product Reviews', headerLabel: 'Product Reviews' },
  { path: '/admin/logs', title: 'Admin Logs', headerLabel: 'Admin Logs' },
  { path: '/admin/users', title: 'User Management', headerLabel: 'User Management' },
  { path: '/admin/users/create', title: 'Create User', headerLabel: 'Create User' },
  { path: '/admin/users/:id', title: 'User Details', headerLabel: 'User Details' },
  { path: '/admin/pending', title: 'Pending Items', headerLabel: 'Pending Items' },
  { path: '/admin/leave-review', title: 'Leave Review', headerLabel: 'Leave Review' },
  { path: '/admin/leave-log', title: 'Leave Log', headerLabel: 'Leave Log' },
  { path: '/admin/product-log', title: 'Product Log', headerLabel: 'Product Log' },
  { path: '/vaultify', title: 'Vaultify', headerLabel: 'Vaultify' },
  { path: '/timetables', title: 'My Timetables', headerLabel: 'My Timetables' },
  { path: '/admin/timetables', title: 'Timetable Assignment', headerLabel: 'Timetable Assignment' },
  { path: '/admin/leave-balance', title: 'Leave Balance', headerLabel: 'Leave Balance' },
];

export function getRouteMeta(pathname: string): RouteMeta | undefined {
  return ROUTE_META.find((route) =>
    matchPath({ path: route.path, end: true }, pathname) !== null
  );
}

export function getDocumentTitle(pathname: string): string {
  const meta = getRouteMeta(pathname);
  return meta ? `${meta.title} | ${APP_TITLE}` : APP_TITLE;
}
