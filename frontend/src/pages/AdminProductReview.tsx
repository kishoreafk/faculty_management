import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { CheckCircle, XCircle } from 'lucide-react';
import api from '../utils/api';
import { formatDate, formatDateTime } from '../utils/dateFormat';
import Modal from '../components/Modal';
import { FormTextarea } from '../components/form';

export default function AdminProductReview() {
  const navigate = useNavigate();
  const [requests, setRequests] = useState<any[]>([]);
  const [selectedRequest, setSelectedRequest] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [showReasonModal, setShowReasonModal] = useState(false);
  const [reviewAction, setReviewAction] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 25;

  useEffect(() => {
    loadRequests();
  }, [page]);

  const loadRequests = async () => {
    const offset = (page - 1) * pageSize;
    const res = await api.get('/admin/product-requests', {
      params: { status: 'PENDING', limit: pageSize, offset }
    });
    const items = Array.isArray(res.data) ? res.data : [];
    const totalHeader = res.headers['x-total-count'];
    const totalCount = totalHeader !== undefined ? Number(totalHeader) : items.length;
    if (items.length === 0 && page > 1 && totalCount > 0) {
      setPage(page - 1);
      return;
    }
    setRequests(items);
    setTotal(totalCount);
  };

  const handleReview = async (action: 'APPROVED' | 'REJECTED') => {
    if (!selectedRequest || selectedRequest.status !== 'PENDING') return;
    setReviewAction(action);
    setReason('');
    setShowReasonModal(true);
  };

  const submitReview = async () => {
    if (!reason.trim()) {
      alert('Please provide a reason');
      return;
    }


    
    setLoading(true);
    try {
      await api.put(`/admin/product-requests/${selectedRequest.id}/review`, { action: reviewAction, reason });
      alert(`Request ${reviewAction?.toLowerCase()}`);
      
      const res = await api.get(`/product-requests/${selectedRequest.id}`);
      setSelectedRequest(res.data);
      loadRequests();
      setShowReasonModal(false);
      setReason('');
      window.dispatchEvent(new Event('notificationUpdate'));
    } catch (err: any) {
      alert(err.response?.data?.error || 'Review failed');
    }
    setLoading(false);
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h1 className="text-3xl font-bold">Product Request Reviews</h1>
            <p className="text-sm text-gray-600 mt-1">Pending Requests ({total})</p>
          </div>
          <button
            onClick={() => navigate('/admin/product-log')}
            className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 transition font-medium"
          >
            📋 View Product Request Log
          </button>
        </div>

        {requests.length === 0 ? (
          <div className="bg-white p-8 rounded-lg shadow text-center text-gray-500">
            No pending requests
          </div>
        ) : (
          <div className="grid gap-4">
            {requests.map((req: any, idx) => (
              <motion.div
                key={req.id}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: idx * 0.05 }}
                className={`bg-white p-6 rounded-lg shadow ${
                  req.status === 'APPROVED' ? 'border-l-4 border-l-green-500' :
                  req.status === 'REJECTED' ? 'border-l-4 border-l-red-500' : ''
                }`}
              >
                <div className="flex justify-between items-start">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <h2 className="text-xl font-semibold">{req.item_name}</h2>
                      <span className={`text-xs px-2 py-1 rounded font-medium ${
                        req.status === 'PENDING' ? 'bg-yellow-100 text-yellow-800' :
                        req.status === 'APPROVED' ? 'bg-green-100 text-green-800' :
                        'bg-red-100 text-red-800'
                      }`}>
                        {req.status}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-4 mt-3 text-sm">
                      <div><span className="text-gray-500">Faculty:</span> {req.faculty_name}</div>
                      <div><span className="text-gray-500">Department:</span> {req.department}</div>
                      <div><span className="text-gray-500">Quantity:</span> {req.quantity}</div>
                      <div><span className="text-gray-500">Date:</span> {formatDate(req.created_at)}</div>
                      <div className="col-span-2"><span className="text-gray-500">Reason:</span> {req.reason}</div>
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      const res = await api.get(`/product-requests/${req.id}`);
                      setSelectedRequest(res.data);
                    }}
                    className="ml-4 bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700"
                  >
                    View Details
                  </button>
                </div>
              </motion.div>
            ))}
          </div>
        )}

        <div className="mt-6 flex flex-col sm:flex-row justify-between items-center gap-3 bg-white p-4 rounded-lg shadow">
          <div className="text-sm text-gray-600">
            Showing {requests.length} of {total} pending requests
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
              className="px-4 py-2 border rounded-lg disabled:opacity-50 text-sm hover:bg-gray-50"
            >
              Previous
            </button>
            <span className="px-3 py-2 text-sm text-gray-700">
              Page {page} of {Math.max(1, Math.ceil(total / pageSize))}
            </span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={page * pageSize >= total}
              className="px-4 py-2 border rounded-lg disabled:opacity-50 text-sm hover:bg-gray-50"
            >
              Next
            </button>
          </div>
        </div>

        <Modal
          open={Boolean(selectedRequest)}
          onOpenChange={(open) => {
            if (!open) setSelectedRequest(null);
          }}
          title="Request Details"
          maxWidthClassName="max-w-md"
          zIndexClassName="z-50"
        >
          {selectedRequest && (
            <>
              <div className="mb-4">
                <p className="font-medium text-lg">{selectedRequest.item_name}</p>
                <div className="mt-3 space-y-2 text-sm">
                  <div><span className="text-gray-500">Faculty:</span> {selectedRequest.faculty_name}</div>
                  <div><span className="text-gray-500">Employee ID:</span> {selectedRequest.employee_id}</div>
                  <div><span className="text-gray-500">Department:</span> {selectedRequest.department}</div>
                  <div><span className="text-gray-500">Designation:</span> {selectedRequest.designation}</div>
                  <div><span className="text-gray-500">Email:</span> {selectedRequest.email}</div>
                  <div><span className="text-gray-500">Quantity:</span> {selectedRequest.quantity}</div>
                  <div><span className="text-gray-500">Requested on:</span> {formatDateTime(selectedRequest.created_at)}</div>
                </div>
                <div className="mt-3">
                  <span className="text-gray-500 text-sm">Reason:</span>
                  <p className="text-sm text-gray-700 mt-1 bg-gray-50 p-3 rounded">{selectedRequest.reason}</p>
                </div>
              </div>
              
              {selectedRequest.status === 'PENDING' ? (
                <div className="flex gap-2">
                  <button
                    onClick={() => handleReview('APPROVED')}
                    disabled={loading}
                    className="flex-1 flex items-center justify-center gap-2 bg-green-600 text-white py-2 rounded-lg hover:bg-green-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2"
                  >
                    <CheckCircle size={18} /> Approve
                  </button>
                  <button
                    onClick={() => handleReview('REJECTED')}
                    disabled={loading}
                    className="flex-1 flex items-center justify-center gap-2 bg-red-600 text-white py-2 rounded-lg hover:bg-red-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2"
                  >
                    <XCircle size={18} /> Reject
                  </button>
                </div>
              ) : (
                <div className={`p-4 rounded-lg mb-4 ${
                  selectedRequest.status === 'APPROVED' ? 'bg-green-50 border border-green-200' : 'bg-red-50 border border-red-200'
                }`}>
                  <p className="font-medium mb-2">Status: {selectedRequest.status}</p>
                  <p className="text-sm text-gray-600">Reviewed by: {selectedRequest.admin_name}</p>
                  {selectedRequest.admin_reason && (
                    <p className="text-sm mt-2">Comments: {selectedRequest.admin_reason}</p>
                  )}
                  {selectedRequest.reviewed_at && (
                    <p className="text-xs text-gray-500 mt-1">Reviewed at: {formatDateTime(selectedRequest.reviewed_at)}</p>
                  )}
                </div>
              )}
              
              <button
                onClick={() => { setSelectedRequest(null); }}
                className="w-full mt-2 bg-gray-300 py-2 rounded-lg hover:bg-gray-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
              >
                Close
              </button>
            </>
          )}
        </Modal>

        {/* Reason Modal */}
        <Modal
          open={showReasonModal}
          onOpenChange={(open) => {
            if (!open) {
              setShowReasonModal(false);
              setReason('');
            }
          }}
          title={`${reviewAction === 'APPROVED' ? 'Approve' : 'Reject'} Product Request`}
          description={`Please provide a reason for ${reviewAction?.toLowerCase()} this product request.`}
          maxWidthClassName="max-w-md"
          zIndexClassName="z-[60]"
        >
          <FormTextarea
            label={`Reason for ${reviewAction?.toLowerCase() ?? 'reviewing'} product request`}
            hideLabel
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Enter reason..."
            className="w-full border rounded-lg p-3 mb-4 min-h-[100px] focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            autoFocus
          />
          <div className="flex gap-2">
            <button
              onClick={submitReview}
              disabled={loading || !reason.trim()}
              className={`flex-1 py-2 rounded-lg font-medium text-white transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${
                reviewAction === 'APPROVED'
                  ? 'bg-green-600 hover:bg-green-700 focus-visible:ring-green-500'
                  : 'bg-red-600 hover:bg-red-700 focus-visible:ring-red-500'
              }`}
            >
              {loading ? 'Processing...' : 'Confirm'}
            </button>
            <button
              onClick={() => {
                setShowReasonModal(false);
                setReason('');
              }}
              disabled={loading}
              className="flex-1 bg-gray-300 py-2 rounded-lg hover:bg-gray-400 transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
            >
              Cancel
            </button>
          </div>
        </Modal>
      </div>
    </div>
  );
}
