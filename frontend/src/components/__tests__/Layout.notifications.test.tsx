import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import Layout from '../Layout';
import AdminTimetableAssignment from '../../pages/AdminTimetableAssignment';
import App from '../../App';
import api from '../../utils/api';
import { DEFAULT_POLL_INTERVAL_MS } from '../../hooks/useNotifications';

vi.mock('../../utils/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    defaults: { baseURL: '/api' },
  },
}));

const mockedApiGet = vi.mocked(api.get);

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

function getCallsFor(url: string) {
  return mockedApiGet.mock.calls.filter(([calledUrl]) => calledUrl === url);
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function NavHelper() {
  const navigate = useNavigate();
  return (
    <div>
      <button onClick={() => navigate('/admin/users')}>Go Users</button>
      <button onClick={() => navigate('/admin/leave-review')}>Go Leaves</button>
    </div>
  );
}

describe('Layout notification polling and single-layout rendering', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    setDocumentHidden(false);
    localStorage.clear();
    mockedApiGet.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setDocumentHidden(false);
  });

  it.each(['FACULTY', 'HOD'])('makes zero notification requests for %s role', async (role) => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Dr. Jane', department: 'CSE', role_name: role },
        }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="*" element={<Layout><NavHelper /></Layout>} />
        </Routes>
      </MemoryRouter>
    );

    await flushMicrotasks();

    // Advance across multiple polling intervals, navigate, and dispatch events
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS * 3);
    });
    fireEvent.click(screen.getByText('Go Users'));
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    fireEvent(window, new Event('notificationUpdate'));
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(0);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);
    expect(screen.getByText('Welcome back, Dr. Jane')).toBeTruthy();
  });

  it('polls only count on mount for ADMIN and lazily fetches list when bell dropdown opens', async () => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: 2 } }) as any;
      }
      if (url === '/dashboard/notifications/list') {
        return Promise.resolve({
          data: {
            total: 2,
            notifications: [
              {
                id: 1,
                type: 'LEAVE',
                faculty_name: 'Prof. Alice',
                leave_type: 'Casual',
                total_days: 2,
                created_at: '2026-01-01T10:00:00Z',
              },
              {
                id: 2,
                type: 'USER',
                faculty_name: 'Dr. Bob',
                email: 'bob@uni.edu',
                created_at: '2026-01-01T09:00:00Z',
              },
            ],
          },
        }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard" element={<Layout><div>Dashboard Content</div></Layout>} />
          <Route path="/admin/leave-review" element={<Layout><div>Leave Review Page</div></Layout>} />
        </Routes>
      </MemoryRouter>
    );

    await flushMicrotasks();

    // Exactly 1 count fetch on mount, 0 list fetches
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);
    expect(screen.getByText('2')).toBeTruthy();

    // Background interval polls only count, never list
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(2);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);

    // Click bell button to open dropdown -> lazily fetches list
    const bellButton = screen.getByText('2').closest('button')!;
    fireEvent.click(bellButton);
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(1);
    expect(screen.getByText(/Prof\. Alice/)).toBeTruthy();
    expect(screen.getByText(/Dr\. Bob/)).toBeTruthy();

    // Clicking a LEAVE notification navigates to /admin/leave-review
    fireEvent.click(screen.getByText(/Prof\. Alice/));
    await flushMicrotasks();
    expect(screen.getByText('Leave Review Page')).toBeTruthy();
  });

  it('pauses polling while document.hidden is true and deduplicates visibilitychange + focus on resume', async () => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Super Admin', department: 'Admin', role_name: 'SUPER_ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: 105 } }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Layout><div>Content</div></Layout>
      </MemoryRouter>
    );

    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
    // Preserves 99+ badge cap
    expect(screen.getByText('99+')).toBeTruthy();

    // Tab becomes hidden
    setDocumentHidden(true);
    fireEvent(document, new Event('visibilitychange'));

    // Advance 3 polling intervals while hidden -> zero requests
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS * 3);
    });
    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);

    // Tab becomes visible and window receives focus back-to-back -> at most 1 refresh
    setDocumentHidden(false);
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(2);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);

    // Polling has resumed after becoming visible
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(3);
  });

  it('immediately refreshes count on notificationUpdate and refreshes list only when dropdown is open', async () => {
    let count = 3;
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: count } }) as any;
      }
      if (url === '/dashboard/notifications/list') {
        return Promise.resolve({
          data: {
            total: count,
            notifications: [
              {
                id: 10,
                type: 'PRODUCT',
                faculty_name: 'Dr. Carl',
                item_name: 'Projector',
                quantity: 1,
                created_at: '2026-01-01T11:00:00Z',
              },
            ],
          },
        }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Layout><div>Content</div></Layout>
      </MemoryRouter>
    );

    await flushMicrotasks();
    expect(screen.getByText('3')).toBeTruthy();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);

    // Immediate notificationUpdate within cooldown while dropdown is closed
    count = 2;
    await act(async () => {
      vi.advanceTimersByTime(100);
      window.dispatchEvent(new Event('notificationUpdate'));
    });
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(2);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);
    expect(screen.getByText('2')).toBeTruthy();

    // Open dropdown -> fetches list once
    const bellButton = screen.getByText('2').closest('button')!;
    fireEvent.click(bellButton);
    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(1);

    // Dispatch notificationUpdate while dropdown is open -> refreshes both count and list
    count = 1;
    await act(async () => {
      window.dispatchEvent(new Event('notificationUpdate'));
    });
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(3);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(2);
    expect(screen.getByText('1')).toBeTruthy();
  });

  it('renders a single Layout and runs one polling timer on /admin/timetables', async () => {
    localStorage.setItem('accessToken', 'fake-token');
    window.history.pushState({}, '', '/admin/timetables');

    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: 4 } }) as any;
      }
      if (url === '/admin/timetables') {
        return Promise.resolve({ data: { files: [] } }) as any;
      }
      if (url === '/admin/faculty') {
        return Promise.resolve({ data: { faculty: [] } }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(<App />);
    await flushMicrotasks();

    // Only one Layout shell (one sidebar brand and one page title)
    expect(screen.getAllByText('Faculty Portal')).toHaveLength(1);
    expect(screen.getByText('Timetable Assignment Management')).toBeTruthy();

    // Only 1 initial notification count request and 0 list requests
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
    expect(getCallsFor('/dashboard/notifications/list')).toHaveLength(0);

    // Advancing one interval fires only 1 more request (proving only 1 timer is active)
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS);
    });
    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(2);
  });

  it('does not render Layout directly inside AdminTimetableAssignment', async () => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/admin/timetables') {
        return Promise.resolve({ data: { files: [] } }) as any;
      }
      if (url === '/admin/faculty') {
        return Promise.resolve({ data: { faculty: [] } }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(<AdminTimetableAssignment />);
    await flushMicrotasks();

    expect(screen.getByText('Timetable Assignment Management')).toBeTruthy();
    expect(screen.queryByText('Faculty Portal')).toBeNull();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(0);
  });

  it('deduplicates concurrent in-flight passive count requests', async () => {
    let resolveCount!: (value: any) => void;
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return new Promise((resolve) => {
          resolveCount = resolve;
        }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Layout><div>Content</div></Layout>
      </MemoryRouter>
    );

    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);

    // Even after advancing past cooldown, another passive trigger while in-flight is deduplicated
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);

    // Resolve the in-flight request
    resolveCount({ data: { total: 7 } });
    await flushMicrotasks();
    expect(screen.getByText('7')).toBeTruthy();
  });

  it('defers polling when tab is initially hidden until it becomes visible', async () => {
    setDocumentHidden(true);
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: 5 } }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Layout><div>Content</div></Layout>
      </MemoryRouter>
    );

    await flushMicrotasks();
    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS * 2);
    });
    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(0);

    // Becoming visible triggers a single count refresh and starts polling
    setDocumentHidden(false);
    fireEvent(document, new Event('visibilitychange'));
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
    expect(screen.getByText('5')).toBeTruthy();
  });

  it('clears timers and event listeners on unmount to prevent memory leaks', async () => {
    mockedApiGet.mockImplementation((url: string) => {
      if (url === '/auth/profile') {
        return Promise.resolve({
          data: { name: 'Admin User', department: 'Admin', role_name: 'ADMIN' },
        }) as any;
      }
      if (url === '/dashboard/notifications') {
        return Promise.resolve({ data: { total: 1 } }) as any;
      }
      return Promise.resolve({ data: {} }) as any;
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Layout><div>Content</div></Layout>
      </MemoryRouter>
    );

    await flushMicrotasks();
    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);

    unmount();

    await act(async () => {
      vi.advanceTimersByTime(DEFAULT_POLL_INTERVAL_MS * 3);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('notificationUpdate'));
    });
    await flushMicrotasks();

    expect(getCallsFor('/dashboard/notifications')).toHaveLength(1);
  });
});
