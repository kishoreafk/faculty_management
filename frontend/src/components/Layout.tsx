import { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';
import { Calendar, Package, FileText, LogOut, Menu, LayoutDashboard, Users, ClipboardList, FolderLock, Clock, Settings, User, Bell, ChevronDown, UserPlus, X } from 'lucide-react';
import api from '../utils/api';
import { formatDateTime } from '../utils/dateFormat';
import Popover from './Popover';
import SkipLink from './SkipLink';
import { getRouteMeta } from '../config/routeMeta';
import IconButton from './IconButton';
import { useNotifications } from '../hooks/useNotifications';

export default function Layout({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<any>(null);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notificationAnnouncement, setNotificationAnnouncement] = useState('');
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const prevNotificationCountRef = useRef<number | null>(null);
  const profileDropdownRef = useRef<HTMLDivElement>(null);
  const notificationRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();

  const { notificationCount, notifications, hasLoadedCount } = useNotifications({
    role: profile?.role_name,
    isOpen: notificationOpen,
    pathname: location.pathname,
  });

  useEffect(() => {
    if (!hasLoadedCount) {
      prevNotificationCountRef.current = null;
      return;
    }
    if (
      prevNotificationCountRef.current !== null &&
      prevNotificationCountRef.current !== notificationCount
    ) {
      setNotificationAnnouncement(
        notificationCount === 0
          ? 'No unread notifications'
          : `${notificationCount} unread ${notificationCount === 1 ? 'notification' : 'notifications'}`
      );
    }
    prevNotificationCountRef.current = notificationCount;
  }, [notificationCount, hasLoadedCount]);

  useEffect(() => {
    // Set initial sidebar state based on screen size
    const handleResize = () => {
      const desktop = window.innerWidth >= 1024;
      setIsDesktop(desktop);
      if (desktop) {
        setSidebarOpen(false);
      }
    };

    handleResize();
    window.addEventListener('resize', handleResize);

    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const el = closedMobileSidebarRef.current;
    if (!el) return;
    if (!isDesktop && !sidebarOpen) {
      el.inert = true;
      el.setAttribute('inert', '');
    } else {
      el.inert = false;
      el.removeAttribute('inert');
    }
  }, [isDesktop, sidebarOpen]);

  useEffect(() => {
    let active = true;
    api
      .get('/auth/profile')
      .then((res) => {
        if (active) {
          setProfile(res.data);
        }
      })
      .catch(() => {
        // Handled by api interceptor / auth state
      });

    return () => {
      active = false;
    };
  }, []);

  const handleNotificationClick = (notification: any) => {
    setNotificationOpen(false);
    
    if (notification.type === 'USER') {
      navigate('/admin/users');
    } else if (notification.type === 'LEAVE') {
      navigate('/admin/leave-review');
    } else if (notification.type === 'PRODUCT') {
      navigate('/admin/product-reviews');
    }
  };

  const modules = [
    { name: 'Dashboard', icon: LayoutDashboard, path: '/dashboard', roles: ['ADMIN', 'HOD', 'FACULTY', 'SUPER_ADMIN'] },
    { name: 'Leave Management', icon: Calendar, path: '/leave', roles: ['HOD', 'FACULTY'] },
    { name: 'Product Requests', icon: Package, path: '/products', roles: ['HOD', 'FACULTY'] },
    { name: 'Vaultify', icon: FolderLock, path: '/vaultify', roles: ['HOD', 'FACULTY'] },
    { name: 'My Timetables', icon: Clock, path: '/timetables', roles: ['HOD', 'FACULTY'] },
    { name: 'User Management', icon: Users, path: '/admin/users', roles: ['ADMIN', 'SUPER_ADMIN'] },
    { name: 'Pending Items', icon: ClipboardList, path: '/admin/pending', roles: ['ADMIN', 'SUPER_ADMIN'] },
    { name: 'Faculty Approvals', icon: FileText, path: '/admin/approvals', roles: ['ADMIN'] },
    { name: 'Product Reviews', icon: Package, path: '/admin/product-reviews', roles: ['ADMIN'] },
    { name: 'Leave Review', icon: Calendar, path: '/admin/leave-review', roles: ['ADMIN'] },
    { name: 'Leave Log', icon: FileText, path: '/admin/leave-log', roles: ['ADMIN', 'SUPER_ADMIN'] },
    { name: 'Product Log', icon: Package, path: '/admin/product-log', roles: ['ADMIN', 'SUPER_ADMIN'] },
    { name: 'Timetable Assignment', icon: Clock, path: '/admin/timetables', roles: ['ADMIN'] },
    { name: 'Leave Balance', icon: Settings, path: '/admin/leave-balance', roles: ['ADMIN', 'SUPER_ADMIN'] },
    { name: 'Admin Logs', icon: FileText, path: '/admin/logs', roles: ['ADMIN', 'SUPER_ADMIN'] }
  ];

  const visibleModules = modules.filter(m => m.roles.includes(profile?.role_name));

  const handleLogout = () => {
    setNotificationOpen(false);
    setProfileDropdownOpen(false);
    setProfile(null);
    localStorage.removeItem('accessToken');
    localStorage.removeItem('refreshToken');
    navigate('/login');
  };

  const sidebarVariants = {
    open: { x: 0, transition: { type: "spring", stiffness: 300, damping: 30 } },
    closed: { x: "-100%", transition: { type: "spring", stiffness: 300, damping: 30 } }
  };

  const overlayVariants = {
    open: { opacity: 1, transition: { duration: 0.2 } },
    closed: { opacity: 0, transition: { duration: 0.2 } }
  };

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <>
      <div className={`${isMobileDrawer ? 'px-4 py-5' : 'p-6'} border-b border-secondary-200/50 flex items-center justify-between gap-2`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 gradient-bg-primary rounded-lg flex items-center justify-center flex-shrink-0">
            <LayoutDashboard className="w-5 h-5 text-white" aria-hidden="true" />
          </div>
          <span className={`${isMobileDrawer ? 'text-lg' : 'text-xl'} font-bold tracking-tight text-gradient-primary truncate`}>Faculty Portal</span>
        </div>
        {isMobileDrawer && (
          <Dialog.Close asChild>
            <IconButton
              ariaLabel="Close navigation menu"
              className="btn btn-ghost p-2 flex-shrink-0 text-secondary-600 hover:text-secondary-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </IconButton>
          </Dialog.Close>
        )}
      </div>

      <nav aria-label="Primary navigation" className="flex-1 px-4 py-6 space-y-2 overflow-y-auto custom-scrollbar">
        {visibleModules.map((module, index) => (
          <motion.div
            key={module.path}
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: index * 0.05 }}
          >
            <Link
              to={module.path}
              aria-current={location.pathname === module.path ? 'page' : undefined}
              onClick={() => !isDesktop && setSidebarOpen(false)}
              className={`group flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 ${
                location.pathname === module.path
                  ? 'gradient-bg-primary text-white shadow-medium'
                  : 'text-secondary-700 hover:bg-secondary-100 hover:shadow-soft'
              }`}
            >
              <module.icon className={`w-5 h-5 flex-shrink-0 transition-colors ${
                location.pathname === module.path ? 'text-white' : 'text-secondary-500 group-hover:text-primary-600'
              }`} />
              <span className="font-medium text-sm">{module.name}</span>
              {location.pathname === module.path && (
                <motion.div
                  layoutId="activeIndicator"
                  className="ml-auto w-1.5 h-6 bg-white rounded-full"
                  transition={{ type: "spring", stiffness: 300, damping: 30 }}
                />
              )}
            </Link>
          </motion.div>
        ))}
      </nav>

      <div className="border-t border-secondary-200/50 p-4">
        <div className="flex items-center gap-3 mb-4 p-3 rounded-lg bg-secondary-50/50">
          <div className="w-10 h-10 bg-primary-100 rounded-full flex items-center justify-center">
            <User className="w-5 h-5 text-primary-600" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm text-secondary-900 truncate">{profile?.name}</p>
            <p className="text-xs text-secondary-600 truncate">{profile?.department}</p>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary-100 text-primary-800 mt-1">
              {profile?.role_name}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="btn btn-ghost w-full justify-start text-danger-600 hover:text-danger-700 hover:bg-danger-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
        >
          <LogOut className="w-5 h-5 flex-shrink-0" />
          <span>Logout</span>
        </button>
      </div>
    </>
  );

  return (
    <Dialog.Root
      open={!isDesktop && sidebarOpen}
      onOpenChange={(open) => {
        if (!isDesktop) {
          setSidebarOpen(open);
        }
      }}
    >
      <div className="min-h-screen bg-gray-200 flex">
        <SkipLink />
        {/* Desktop Static Sidebar */}
        {isDesktop && (
          <aside className="static inset-y-0 left-0 z-30 w-64 bg-white shadow-xl border-r border-gray-200 flex flex-col">
            {renderSidebarContent(false)}
          </aside>
        )}

        {/* Closed Mobile Sidebar (off-screen, inert, aria-hidden) */}
        {!isDesktop && !sidebarOpen && (
          <aside
            ref={closedMobileSidebarRef}
            aria-hidden="true"
            className="fixed inset-y-0 left-0 z-30 w-64 -translate-x-full bg-white shadow-xl border-r border-gray-200 flex flex-col pointer-events-none lg:hidden"
          >
            {renderSidebarContent(false)}
          </aside>
        )}

        {/* Open Mobile Drawer Dialog */}
        <AnimatePresence>
          {!isDesktop && sidebarOpen && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild forceMount>
                <motion.div
                  initial="closed"
                  animate="open"
                  exit="closed"
                  variants={overlayVariants}
                  className="fixed inset-0 bg-black/50 backdrop-blur-sm z-20 lg:hidden"
                />
              </Dialog.Overlay>
              <Dialog.Content asChild forceMount aria-modal="true" aria-describedby={undefined}>
                <motion.aside
                  initial="closed"
                  animate="open"
                  exit="closed"
                  variants={sidebarVariants}
                  className="fixed inset-y-0 left-0 z-30 w-64 bg-white shadow-xl border-r border-gray-200 flex flex-col focus:outline-none lg:hidden"
                >
                  <Dialog.Title className="sr-only">Navigation menu</Dialog.Title>
                  {renderSidebarContent(true)}
                </motion.aside>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>

        {/* Main Content */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="bg-white shadow-md px-6 py-4 flex items-center justify-between sticky top-0 z-10 border-b border-gray-200">
            <div className="flex items-center gap-4">
              <Dialog.Trigger asChild>
                <IconButton
                  className="btn btn-ghost p-2 text-secondary-600 hover:text-secondary-900 lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                  ariaLabel="Toggle menu"
                  aria-expanded={sidebarOpen}
                >
                  <Menu className="w-6 h-6" aria-hidden="true" />
                </IconButton>
              </Dialog.Trigger>
              <div>
                <h2 className="text-xl font-semibold text-secondary-900">
                  {getRouteMeta(location.pathname)?.headerLabel || 'Dashboard'}
                </h2>
                <p className="text-sm text-secondary-600">Welcome back, {profile?.name}</p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <Popover
                open={notificationOpen}
                onOpenChange={setNotificationOpen}
                ariaLabel="Notifications"
                contentClassName="w-96 bg-white rounded-xl shadow-large border border-secondary-200 overflow-hidden max-h-[500px] flex flex-col"
                trigger={
                  <IconButton
                    ariaLabel={
                      notificationCount > 0
                        ? `Notifications (${notificationCount} pending)`
                        : 'Notifications'
                    }
                    className="btn btn-ghost p-2 relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                  >
                    <Bell className="w-5 h-5 text-secondary-600" aria-hidden="true" />
                    {notificationCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-1 -right-1 min-w-[20px] h-5 bg-danger-500 text-white text-xs font-semibold rounded-full flex items-center justify-center px-1.5"
                      >
                        {notificationCount > 99 ? '99+' : notificationCount}
                      </span>
                    )}
                  </IconButton>
                }
              >
                <Bell className="w-5 h-5 text-secondary-600" aria-hidden="true" />
                {notificationCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1 -right-1 min-w-[20px] h-5 bg-danger-500 text-white text-xs font-semibold rounded-full flex items-center justify-center px-1.5"
                  >
                    {notificationCount > 99 ? '99+' : notificationCount}
                  </span>
                )}
              </IconButton>
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {notificationAnnouncement}
              </span>
              
              <AnimatePresence>
                {notificationOpen && (
                  <motion.div
                    id="header-notifications-panel"
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    className="absolute right-0 mt-2 w-96 bg-white rounded-xl shadow-large border border-secondary-200 overflow-hidden z-50 max-h-[500px] flex flex-col"
                  >
                    <div className="p-4 bg-gradient-to-r from-primary-50 to-accent-50 border-b border-secondary-200">
                      <h3 className="font-semibold text-secondary-900">Notifications</h3>
                      <p className="text-xs text-secondary-600 mt-1">{notificationCount} pending items</p>
                    </div>
                  ) : (
                    <div className="divide-y divide-secondary-100">
                      {notifications.map((notif, idx) => (
                        <button
                          key={`${notif.type}-${notif.id}-${idx}`}
                          type="button"
                          onClick={() => handleNotificationClick(notif)}
                          className="w-full p-4 hover:bg-secondary-50 transition-colors text-left flex items-start gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                        >
                          <div className="flex-shrink-0 mt-1">
                            {notif.type === 'USER' && (
                              <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
                                <UserPlus className="w-4 h-4 text-blue-600" />
                              </div>
                            )}
                            {notif.type === 'LEAVE' && (
                              <div className="w-8 h-8 bg-green-100 rounded-full flex items-center justify-center">
                                <Calendar className="w-4 h-4 text-green-600" />
                              </div>
                            )}
                            {notif.type === 'PRODUCT' && (
                              <div className="w-8 h-8 bg-purple-100 rounded-full flex items-center justify-center">
                                <Package className="w-4 h-4 text-purple-600" />
                              </div>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-secondary-900 text-sm">
                              {notif.type === 'USER' && `New User Registration`}
                              {notif.type === 'LEAVE' && `Leave Application`}
                              {notif.type === 'PRODUCT' && `Product Request`}
                            </p>
                            <p className="text-sm text-secondary-700 mt-1 truncate">
                              {notif.faculty_name}
                              {notif.type === 'LEAVE' && ` - ${notif.leave_type} (${notif.total_days} days)`}
                              {notif.type === 'PRODUCT' && ` - ${notif.item_name} (${notif.quantity})`}
                              {notif.type === 'USER' && ` - ${notif.email}`}
                            </p>
                            <p className="text-xs text-secondary-500 mt-1">
                              {formatDateTime(notif.created_at)}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                
                {notifications.length > 0 && (
                  <div className="p-3 border-t border-secondary-200 bg-secondary-50">
                    <Link
                      to="/admin/pending"
                      onClick={() => setNotificationOpen(false)}
                      className="text-sm text-primary-600 hover:text-primary-700 font-medium block text-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                    >
                      View All Pending Items
                    </Link>
                  </div>
                )}
              </Popover>

              <Popover
                open={profileDropdownOpen}
                onOpenChange={setProfileDropdownOpen}
                ariaLabel="User profile menu"
                contentClassName="w-72 bg-white rounded-xl shadow-large border border-secondary-200 overflow-hidden"
                trigger={
                  <IconButton
                    ariaLabel="User profile menu"
                    className="flex items-center gap-2 btn btn-ghost p-2 hover:bg-secondary-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                  >
                    <div className="w-8 h-8 bg-primary-100 rounded-full flex items-center justify-center">
                      <User className="w-4 h-4 text-primary-600" aria-hidden="true" />
                    </div>
                    <ChevronDown className="w-4 h-4 text-secondary-600" aria-hidden="true" />
                  </IconButton>
                }
              >
                <div className="p-4 bg-gradient-to-r from-primary-50 to-accent-50 border-b border-secondary-200">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 bg-primary-100 rounded-full flex items-center justify-center">
                      <User className="w-6 h-6 text-primary-600" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-secondary-900 truncate">{profile?.name}</p>
                      <p className="text-sm text-secondary-600 truncate">{profile?.email}</p>
                    </div>
                  </div>
                </div>
                
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between py-2 px-3 bg-secondary-50 rounded-lg">
                    <span className="text-sm text-secondary-600">Department</span>
                    <span className="text-sm font-medium text-secondary-900">{profile?.department}</span>
                  </div>
                  <div className="flex items-center justify-between py-2 px-3 bg-secondary-50 rounded-lg">
                    <span className="text-sm text-secondary-600">Access Level</span>
                    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-primary-100 text-primary-800">
                      {profile?.role_name}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-2 px-3 bg-secondary-50 rounded-lg">
                    <span className="text-sm text-secondary-600">Faculty Type</span>
                    <span className="text-sm font-medium text-secondary-900">{profile?.faculty_type_name}</span>
                  </div>
                  <div className="flex items-center justify-between py-2 px-3 bg-secondary-50 rounded-lg">
                    <span className="text-sm text-secondary-600">Employee ID</span>
                    <span className="text-sm font-medium text-secondary-900">{profile?.employee_id}</span>
                  </div>
                </div>
                
                <div className="p-3 border-t border-secondary-200">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      handleLogout();
                    }}
                    className="w-full btn btn-ghost justify-start text-danger-600 hover:text-danger-700 hover:bg-danger-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Logout</span>
                  </button>
                </div>
              </Popover>
            </div>
          </header>

          <main id="main-content" tabIndex={-1} className="flex-1 overflow-auto p-6 scroll-pt-28 sm:scroll-pt-20 focus:outline-none">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
              className="max-w-7xl mx-auto"
            >
              {children}
            </motion.div>
          </main>
        </div>
      </div>
    </Dialog.Root>
  );
}
