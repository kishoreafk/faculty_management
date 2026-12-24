import { useEffect, useState } from 'react';
import axios from 'axios';
import api from '../utils/api';
import { formatDateTime } from '../utils/dateFormat';
import { useNavigate } from 'react-router-dom';
import DataTable, { RowActionButton, type DataTableColumn } from '../components/DataTable';
import { FormField, FormSelect } from '../components/form';

export default function AdminLogs() {
  const navigate = useNavigate();
  const [logs, setLogs] = useState<any>({ items: [], total: 0 });
  const [actionTypeInput, setActionTypeInput] = useState('');
  const [filters, setFilters] = useState({
    resource_type: '',
    action_type: '',
    from: '',
    to: '',
    page: 1
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) =>
        prev.action_type === actionTypeInput
          ? prev
          : { ...prev, action_type: actionTypeInput, page: 1 }
      );
    }, 300);

    return () => clearTimeout(timer);
  }, [actionTypeInput]);

  useEffect(() => {
    const controller = new AbortController();

    const loadLogs = async () => {
      const params = new URLSearchParams();
      Object.entries(filters).forEach(([key, value]) => {
        if (value) params.append(key, value.toString());
      });
      try {
        const res = await api.get(`/admin/logs?${params}`, {
          signal: controller.signal
        });
        if (!controller.signal.aborted) {
          setLogs(res.data);
        }
      } catch (error) {
        if (axios.isCancel(error)) return;
        console.error('Failed to fetch logs', error);
      }
    };

    loadLogs();

    return () => controller.abort();
  }, [filters]);

  const getActionColor = (action: string) => {
    if (action.includes('APPROVE')) return 'text-green-600';
    if (action.includes('REJECT')) return 'text-red-600';
    if (action.includes('DELETE')) return 'text-red-600';
    if (action.includes('EDIT')) return 'text-blue-600';
    return 'text-gray-600';
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-3xl font-bold mb-6">Admin Activity Logs</h1>

        <div className="bg-white p-6 rounded-lg shadow mb-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <FormSelect
              label="Resource Type"
              value={filters.resource_type}
              onChange={(e) => setFilters({ ...filters, resource_type: e.target.value, page: 1 })}
              labelClassName="block text-sm font-medium mb-1"
              className="w-full px-4 py-2 border rounded-lg"
            >
              <option value="">All</option>
              <option value="leave_application">Leave Application</option>
              <option value="product_request">Product Request</option>
              <option value="timetable">Timetable</option>
              <option value="faculty">Faculty</option>
              <option value="leave_balance">Leave Balance</option>
            </FormSelect>
            <FormField
              label="Search Action Type"
              type="text"
              value={actionTypeInput}
              onChange={(e) => setActionTypeInput(e.target.value)}
              placeholder="e.g., APPROVE, REJECT, USER..."
              labelClassName="block text-sm font-medium mb-1"
              className="w-full px-4 py-2 border rounded-lg"
            />
            <FormField
              label="From Date"
              type="date"
              value={filters.from}
              onChange={(e) => setFilters({ ...filters, from: e.target.value, page: 1 })}
              labelClassName="block text-sm font-medium mb-1"
              className="w-full px-4 py-2 border rounded-lg"
            />
            <FormField
              label="To Date"
              type="date"
              value={filters.to}
              onChange={(e) => setFilters({ ...filters, to: e.target.value, page: 1 })}
              labelClassName="block text-sm font-medium mb-1"
              className="w-full px-4 py-2 border rounded-lg"
            />
          </div>
        </div>

        <div className="bg-white rounded-lg shadow overflow-hidden">
          <DataTable
            caption="Admin activity logs"
            data={logs.items}
            getRowKey={(log: any) => log.id}
            animateRows
            tableClassName="w-full"
            theadClassName="bg-gray-50"
            tbodyClassName="divide-y"
            defaultHeaderClassName="px-6 py-3 text-left text-sm font-medium"
            defaultCellClassName="px-6 py-4"
            rowClassName=""
            columns={
              [
                {
                  id: 'timestamp',
                  header: 'Timestamp',
                  cellClassName: 'px-6 py-4 text-sm',
                  render: (log) => formatDateTime(log.created_at),
                },
                {
                  id: 'admin',
                  header: 'Admin',
                  render: (log) => (
                    <>
                      <div className="font-medium">{log.admin_name}</div>
                      <div className="text-sm text-gray-500">{log.admin_email}</div>
                    </>
                  ),
                },
                {
                  id: 'action',
                  header: 'Action',
                  render: (log) => (
                    <span className={`font-medium ${getActionColor(log.action_type)}`}>
                      {log.action_type}
                    </span>
                  ),
                },
                {
                  id: 'resource',
                  header: 'Resource',
                  cellClassName: 'px-6 py-4 text-sm',
                  render: (log) => (
                    <>
                      <div>{log.resource_type}</div>
                      <div className="text-gray-500">ID: {log.resource_id}</div>
                    </>
                  ),
                },
                {
                  id: 'details',
                  header: 'Details',
                  render: (log) =>
                    (log.resource_type === 'leave_application' || log.resource_type === 'product_request') &&
                    log.resource_id ? (
                      <RowActionButton
                        ariaLabel={`View details for ${log.action_type} on ${log.resource_type} #${log.resource_id}`}
                        onClick={() => {
                          if (log.resource_type === 'leave_application') {
                            navigate('/admin/leave-log');
                          } else if (log.resource_type === 'product_request') {
                            navigate('/admin/product-log');
                          }
                        }}
                        className="text-blue-600 hover:underline text-sm"
                      >
                        View Details
                      </RowActionButton>
                    ) : null,
                },
              ] satisfies DataTableColumn<any>[]
            }
          />

          <div className="px-6 py-4 border-t flex justify-between items-center">
            <div className="text-sm text-gray-600">
              Total: {logs.total} logs
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setFilters({ ...filters, page: Math.max(1, filters.page - 1) })}
                disabled={filters.page === 1}
                className="px-4 py-2 border rounded-lg disabled:opacity-50"
              >
                Previous
              </button>
              <span className="px-4 py-2">Page {filters.page}</span>
              <button
                onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
                disabled={filters.page * 50 >= logs.total}
                className="px-4 py-2 border rounded-lg disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
