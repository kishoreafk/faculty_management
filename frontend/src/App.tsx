import { Component, type ReactNode, Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import { usePageTitle } from './hooks/usePageTitle';

function AppRoutes() {
  usePageTitle();

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/dashboard" element={<ProtectedRoute><Layout><Dashboard /></Layout></ProtectedRoute>} />
      <Route path="/leave" element={<ProtectedRoute><Layout><LeaveManagement /></Layout></ProtectedRoute>} />
      <Route path="/products" element={<ProtectedRoute><Layout><ProductRequests /></Layout></ProtectedRoute>} />
      <Route path="/admin/approvals" element={<ProtectedRoute><Layout><AdminApprovals /></Layout></ProtectedRoute>} />
      <Route path="/admin/product-reviews" element={<ProtectedRoute><Layout><AdminProductReview /></Layout></ProtectedRoute>} />
      <Route path="/admin/logs" element={<ProtectedRoute><Layout><AdminLogs /></Layout></ProtectedRoute>} />
      <Route path="/admin/users" element={<ProtectedRoute><Layout><AdminUsers /></Layout></ProtectedRoute>} />
      <Route path="/admin/users/create" element={<ProtectedRoute><Layout><AdminCreateUser /></Layout></ProtectedRoute>} />
      <Route path="/admin/users/:id" element={<ProtectedRoute><Layout><AdminUserDetail /></Layout></ProtectedRoute>} />
      <Route path="/admin/pending" element={<ProtectedRoute><Layout><AdminPendingItems /></Layout></ProtectedRoute>} />
      <Route path="/admin/leave-review" element={<ProtectedRoute><Layout><AdminLeaveReview /></Layout></ProtectedRoute>} />
      <Route path="/admin/leave-log" element={<ProtectedRoute><Layout><AdminLeaveLog /></Layout></ProtectedRoute>} />
      <Route path="/admin/product-log" element={<ProtectedRoute><Layout><AdminProductLog /></Layout></ProtectedRoute>} />
      <Route path="/vaultify" element={<ProtectedRoute><Layout><Vaultify /></Layout></ProtectedRoute>} />
      <Route path="/timetables" element={<ProtectedRoute><Layout><TimetableFiles /></Layout></ProtectedRoute>} />
      <Route path="/admin/timetables" element={<ProtectedRoute><Layout><AdminTimetableAssignment /></Layout></ProtectedRoute>} />
      <Route path="/admin/leave-balance" element={<ProtectedRoute><Layout><AdminLeaveBalance /></Layout></ProtectedRoute>} />
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}

const Login = lazy(() => import('./pages/Login'));
const Signup = lazy(() => import('./pages/Signup'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const LeaveManagement = lazy(() => import('./pages/LeaveManagement'));
const AdminApprovals = lazy(() => import('./pages/AdminApprovals'));
const ProductRequests = lazy(() => import('./pages/ProductRequests'));
const AdminProductReview = lazy(() => import('./pages/AdminProductReview'));
const AdminLogs = lazy(() => import('./pages/AdminLogs'));
const AdminUsers = lazy(() => import('./pages/AdminUsers'));
const AdminUserDetail = lazy(() => import('./pages/AdminUserDetail'));
const AdminCreateUser = lazy(() => import('./pages/AdminCreateUser'));
const AdminPendingItems = lazy(() => import('./pages/AdminPendingItems'));
const AdminLeaveReview = lazy(() => import('./pages/AdminLeaveReview'));
const AdminLeaveLog = lazy(() => import('./pages/AdminLeaveLog'));
const AdminProductLog = lazy(() => import('./pages/AdminProductLog'));
const Vaultify = lazy(() => import('./pages/Vaultify'));
const TimetableFiles = lazy(() => import('./pages/TimetableFiles'));
const AdminTimetableAssignment = lazy(() => import('./pages/AdminTimetableAssignment'));
const AdminLeaveBalance = lazy(() => import('./pages/AdminLeaveBalance'));

function RouteLoadingFallback({ inline = false }: { inline?: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={
        inline
          ? 'flex items-center justify-center py-24'
          : 'min-h-screen flex items-center justify-center bg-gray-200'
      }
    >
      <div className="flex items-center gap-3 text-gray-600">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        <span className="text-sm font-medium">Loading...</span>
      </div>
    </div>
  );
}

interface RouteErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
}

class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): RouteErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-gray-200 p-6">
          <div className="card max-w-md w-full p-6 text-center space-y-4">
            <h2 className="text-lg font-semibold text-gray-900">Unable to load page</h2>
            <p className="text-sm text-gray-600">
              A network error occurred while loading this view. Reload the page to try again.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn btn-primary"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function ProtectedLayoutRoute({ children }: { children: ReactNode }) {
  return (
    <ProtectedRoute>
      <Layout>
        <Suspense fallback={<RouteLoadingFallback inline />}>{children}</Suspense>
      </Layout>
    </ProtectedRoute>
  );
}

function AppRoutes() {
  const location = useLocation();

  return (
    <RouteErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/dashboard" element={<ProtectedLayoutRoute><Dashboard /></ProtectedLayoutRoute>} />
          <Route path="/leave" element={<ProtectedLayoutRoute><LeaveManagement /></ProtectedLayoutRoute>} />
          <Route path="/products" element={<ProtectedLayoutRoute><ProductRequests /></ProtectedLayoutRoute>} />
          <Route path="/admin/approvals" element={<ProtectedLayoutRoute><AdminApprovals /></ProtectedLayoutRoute>} />
          <Route path="/admin/product-reviews" element={<ProtectedLayoutRoute><AdminProductReview /></ProtectedLayoutRoute>} />
          <Route path="/admin/logs" element={<ProtectedLayoutRoute><AdminLogs /></ProtectedLayoutRoute>} />
          <Route path="/admin/users" element={<ProtectedLayoutRoute><AdminUsers /></ProtectedLayoutRoute>} />
          <Route path="/admin/users/create" element={<ProtectedLayoutRoute><AdminCreateUser /></ProtectedLayoutRoute>} />
          <Route path="/admin/users/:id" element={<ProtectedLayoutRoute><AdminUserDetail /></ProtectedLayoutRoute>} />
          <Route path="/admin/pending" element={<ProtectedLayoutRoute><AdminPendingItems /></ProtectedLayoutRoute>} />
          <Route path="/admin/leave-review" element={<ProtectedLayoutRoute><AdminLeaveReview /></ProtectedLayoutRoute>} />
          <Route path="/admin/leave-log" element={<ProtectedLayoutRoute><AdminLeaveLog /></ProtectedLayoutRoute>} />
          <Route path="/admin/product-log" element={<ProtectedLayoutRoute><AdminProductLog /></ProtectedLayoutRoute>} />
          <Route path="/vaultify" element={<ProtectedLayoutRoute><Vaultify /></ProtectedLayoutRoute>} />
          <Route path="/timetables" element={<ProtectedLayoutRoute><TimetableFiles /></ProtectedLayoutRoute>} />
          <Route path="/admin/timetables" element={<ProtectedLayoutRoute><AdminTimetableAssignment /></ProtectedLayoutRoute>} />
          <Route path="/admin/leave-balance" element={<ProtectedLayoutRoute><AdminLeaveBalance /></ProtectedLayoutRoute>} />
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </RouteErrorBoundary>
  );
}

function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const token = localStorage.getItem('accessToken');
  return token ? <>{children}</> : <Navigate to="/login" replace />;
}

export default App;
