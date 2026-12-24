import { useState, useEffect } from 'react';
import { Package, FileText } from 'lucide-react';
import api from '../utils/api';
import { formatDateTime } from '../utils/dateFormat';
import DataTable, { RowActionButton, type DataTableColumn } from '../components/DataTable';
import FilterTabs from '../components/FilterTabs';

export default function AdminPendingItems() {
  const toast = useToast();
  const [tab, setTab] = useState<'leave' | 'product'>('leave');
  const [leaveApps, setLeaveApps] = useState<any[]>([]);
  const [productReqs, setProductReqs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (tab === 'leave') fetchLeave();
    else fetchProducts();
  }, [tab]);

  const fetchLeave = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/admin/pending/leave');
      setLeaveApps(data);
    } catch (error) {
      console.error('Failed to fetch leave', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchProducts = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/admin/pending/product');
      setProductReqs(data);
    } catch (error) {
      console.error('Failed to fetch products', error);
    } finally {
      setLoading(false);
    }
  };

  const handleLeaveReview = async (id: number, action: 'APPROVED' | 'REJECTED') => {
    const reason = prompt(`Reason for ${action.toLowerCase()}:`);
    if (!reason || reason.trim() === '') {
      toast.error('Reason is required');
      return;
    }

    try {
      await api.put(`/admin/leave/${id}/review`, { action, reason: reason.trim() });
      toast.success(`Leave ${action.toLowerCase()} successfully`);
      await fetchLeave();
      // Trigger notification refresh by dispatching custom event
      window.dispatchEvent(new Event('notificationUpdate'));
    } catch (error) {
      toast.error('Failed to review leave');
    }
  };

  const handleProductReview = async (id: number, action: 'APPROVED' | 'REJECTED') => {
    const reason = prompt(`Reason for ${action.toLowerCase()}:`);
    if (!reason || reason.trim() === '') {
      toast.error('Reason is required');
      return;
    }

    try {
      await api.put(`/admin/product/${id}/review`, { action, reason: reason.trim() });
      toast.success(`Product request ${action.toLowerCase()} successfully`);
      await fetchProducts();
      // Trigger notification refresh by dispatching custom event
      window.dispatchEvent(new Event('notificationUpdate'));
    } catch (error) {
      toast.error('Failed to review product request');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-secondary-900">Pending Items</h1>
          <p className="text-secondary-600 mt-1">Review and manage pending requests</p>
        </div>
        <div className="flex items-center gap-2">
          <div className={`w-3 h-3 rounded-full ${tab === 'leave' ? 'bg-accent-500' : 'bg-primary-500'}`}></div>
          <span className="text-sm font-medium text-secondary-700 capitalize">{tab} Requests</span>
        </div>
      </div>

      <FilterTabs
        ariaLabel="Pending item categories"
        mode="tablist"
        value={tab}
        onChange={setTab}
        className="flex flex-col sm:flex-row gap-3 sm:gap-4"
        buttonClassName="btn flex-1 sm:flex-none"
        activeClassName="btn-primary"
        inactiveClassName="btn-secondary"
        options={[
          { value: 'leave', label: 'Leave Applications', id: 'pending-tab-leave' },
          { value: 'product', label: 'Product Requests', id: 'pending-tab-product' },
        ]}
      />

      {loading ? (
        <LoadingIndicator className="py-8" />
      ) : (
        <>
          {tab === 'product' && (
            <div className="card" role="tabpanel" aria-labelledby="pending-tab-product">
              <DataTable
                caption="Pending product requests"
                data={productReqs}
                getRowKey={(req) => req.id}
                wrapperClassName="table-responsive"
                tableClassName="table"
                theadClassName=""
                tbodyClassName=""
                defaultHeaderClassName=""
                defaultCellClassName=""
                rowClassName=""
                emptyState={
                  <div className="text-center py-12">
                    <Package className="w-12 h-12 text-secondary-400 mx-auto mb-4" />
                    <p className="text-secondary-500">No pending product requests</p>
                  </div>
                }
                columns={
                  [
                    {
                      id: 'faculty',
                      header: 'Faculty',
                      render: (req) => (
                        <div>
                          <p className="font-semibold text-secondary-900">{req.faculty_name}</p>
                          <p className="text-sm text-secondary-600">{req.email}</p>
                          <p className="text-xs text-secondary-500 lg:hidden mt-1">{req.department}</p>
                        </div>
                      ),
                    },
                    {
                      id: 'department',
                      header: 'Department',
                      headerClassName: 'hidden lg:table-cell',
                      cellClassName: 'hidden lg:table-cell text-secondary-700',
                      render: (req) => req.department,
                    },
                    {
                      id: 'item',
                      header: 'Item',
                      render: (req) => (
                        <>
                          <p className="font-semibold text-secondary-900">{req.item_name}</p>
                          <p className="text-sm text-secondary-600 md:hidden mt-1">{req.reason}</p>
                        </>
                      ),
                    },
                    {
                      id: 'quantity',
                      header: 'Qty',
                      headerClassName: 'text-center',
                      cellClassName: 'text-center',
                      render: (req) => <span className="badge badge-info">{req.quantity}</span>,
                    },
                    {
                      id: 'reason',
                      header: 'Reason',
                      headerClassName: 'hidden md:table-cell',
                      cellClassName: 'hidden md:table-cell text-secondary-600',
                      render: (req) => req.reason,
                    },
                    {
                      id: 'actions',
                      header: 'Actions',
                      headerClassName: 'text-center',
                      render: (req) => (
                        <div className="flex flex-col sm:flex-row gap-2 justify-center">
                          <RowActionButton
                            ariaLabel={`Approve ${req.item_name} request by ${req.faculty_name}`}
                            onClick={() => handleProductReview(req.id, 'APPROVED')}
                            className="btn btn-success text-xs px-3 py-1"
                          >
                            Approve
                          </RowActionButton>
                          <RowActionButton
                            ariaLabel={`Reject ${req.item_name} request by ${req.faculty_name}`}
                            onClick={() => handleProductReview(req.id, 'REJECTED')}
                            className="btn btn-danger text-xs px-3 py-1"
                          >
                            Reject
                          </RowActionButton>
                        </div>
                      ),
                    },
                  ] satisfies DataTableColumn<any>[]
                }
              />
            </div>
          )}

          {tab === 'leave' && (
            <div className="card" role="tabpanel" aria-labelledby="pending-tab-leave">
              <DataTable
                caption="Pending leave applications"
                data={leaveApps}
                getRowKey={(app) => app.id}
                wrapperClassName="table-responsive"
                tableClassName="table"
                theadClassName=""
                tbodyClassName=""
                defaultHeaderClassName=""
                defaultCellClassName=""
                rowClassName=""
                emptyState={
                  <div className="text-center py-12">
                    <FileText className="w-12 h-12 text-secondary-400 mx-auto mb-4" />
                    <p className="text-secondary-500">No pending leave applications</p>
                  </div>
                }
                columns={
                  [
                    {
                      id: 'faculty',
                      header: 'Faculty',
                      render: (app) => (
                        <div>
                          <p className="font-semibold text-secondary-900">{app.faculty_name}</p>
                          <p className="text-sm text-secondary-600">{app.email}</p>
                          <p className="text-xs text-secondary-500 lg:hidden mt-1">{app.department}</p>
                        </div>
                      ),
                    },
                    {
                      id: 'department',
                      header: 'Department',
                      headerClassName: 'hidden lg:table-cell',
                      cellClassName: 'hidden lg:table-cell text-secondary-700',
                      render: (app) => app.department,
                    },
                    {
                      id: 'leaveType',
                      header: 'Leave Type',
                      render: (app) => (
                        <>
                          <span className="badge badge-info">{app.leave_type}</span>
                          <div className="text-xs text-secondary-600 mt-1 md:hidden">
                            <div>{formatDateTime(app.start_date)}</div>
                            <div>to {formatDateTime(app.end_date)}</div>
                          </div>
                        </>
                      ),
                    },
                    {
                      id: 'dates',
                      header: 'Dates',
                      headerClassName: 'hidden md:table-cell',
                      cellClassName: 'hidden md:table-cell',
                      render: (app) => (
                        <div className="text-sm text-secondary-900">
                          <p>{formatDateTime(app.start_date)}</p>
                          <p className="text-secondary-600">to {formatDateTime(app.end_date)}</p>
                        </div>
                      ),
                    },
                    {
                      id: 'days',
                      header: 'Days',
                      headerClassName: 'text-center',
                      cellClassName: 'text-center',
                      render: (app) => (
                        <span className="font-semibold text-secondary-900">{app.total_days}</span>
                      ),
                    },
                    {
                      id: 'actions',
                      header: 'Actions',
                      headerClassName: 'text-center',
                      render: (app) => (
                        <div className="flex flex-col sm:flex-row gap-2 justify-center">
                          <RowActionButton
                            ariaLabel={`Approve ${app.leave_type} leave for ${app.faculty_name}`}
                            onClick={() => handleLeaveReview(app.id, 'APPROVED')}
                            className="btn btn-success text-xs px-3 py-1"
                          >
                            Approve
                          </RowActionButton>
                          <RowActionButton
                            ariaLabel={`Reject ${app.leave_type} leave for ${app.faculty_name}`}
                            onClick={() => handleLeaveReview(app.id, 'REJECTED')}
                            className="btn btn-danger text-xs px-3 py-1"
                          >
                            Reject
                          </RowActionButton>
                        </div>
                      ),
                    },
                  ] satisfies DataTableColumn<any>[]
                }
              />
            </div>
          )}


        </>
      )}
    </div>
  );
}
