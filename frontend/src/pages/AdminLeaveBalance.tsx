import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import api from '../utils/api';
import DataTable, { RowActionButton, type DataTableColumn } from '../components/DataTable';
import { FormField, FormSelect } from '../components/form';

interface Faculty {
  id: number;
  name: string;
  employee_id: string;
  department: string;
  designation: string;
}

interface LeaveBalance {
  leave_type_id: number;
  name: string;
  code: string;
  balance: number;
  reserved: number;
  available: number;
}

export default function AdminLeaveBalance() {
  const [faculties, setFaculties] = useState<Faculty[]>([]);
  const [selectedFaculty, setSelectedFaculty] = useState<number | null>(null);
  const [balances, setBalances] = useState<LeaveBalance[]>([]);
  const [loading, setLoading] = useState(false);
  const [editMode, setEditMode] = useState<number | null>(null);
  const [newBalance, setNewBalance] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    fetchFaculties();
  }, []);

  const fetchFaculties = async () => {
    try {
      const res = await api.get('/admin/faculty');
      setFaculties(res.data);
    } catch (error) {
      console.error('Failed to fetch faculties', error);
    }
  };

  const fetchBalances = async (facultyId: number) => {
    setLoading(true);
    try {
      const res = await api.get(`/admin/leave/balance/${facultyId}`);
      setBalances(res.data);
    } catch (error) {
      console.error('Failed to fetch balances', error);
    } finally {
      setLoading(false);
    }
  };

  const handleFacultySelect = (facultyId: number) => {
    setSelectedFaculty(facultyId);
    fetchBalances(facultyId);
    setEditMode(null);
  };

  const handleEdit = (leaveTypeId: number, currentBalance: number) => {
    setEditMode(leaveTypeId);
    setNewBalance(currentBalance.toString());
    setReason('');
  };

  const handleUpdate = async (leaveTypeId: number) => {
    if (!reason || reason.trim().length < 10) {
      alert('Reason must be at least 10 characters');
      return;
    }

    try {
      await api.put('/admin/leave/balance', {
        faculty_id: selectedFaculty,
        leave_type_id: leaveTypeId,
        new_balance: parseFloat(newBalance),
        reason: reason.trim()
      });
      alert('Leave balance updated successfully');
      setEditMode(null);
      if (selectedFaculty) fetchBalances(selectedFaculty);
    } catch (error: any) {
      alert(error.response?.data?.error || 'Failed to update balance');
    }
  };

  const selectedFacultyData = faculties.find(f => f.id === selectedFaculty);

  return (
    <div className="min-h-screen bg-white p-6">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-6xl mx-auto"
      >
        <h1 className="text-3xl font-bold text-gray-800 mb-6">Manage Faculty Leave Balances</h1>

        <div className="bg-white rounded-lg shadow-lg p-6 mb-6">
          <FormSelect
            label="Select Faculty"
            labelClassName="block text-sm font-medium text-gray-700 mb-2"
            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            value={selectedFaculty || ''}
            onChange={(e) => handleFacultySelect(Number(e.target.value))}
          >
            <option value="">-- Select Faculty --</option>
            {faculties.map(faculty => (
              <option key={faculty.id} value={faculty.id}>
                {faculty.name} ({faculty.employee_id}) - {faculty.department}
              </option>
            ))}
          </FormSelect>
        </div>

        {selectedFacultyData && (
          <div className="bg-white rounded-lg shadow-lg p-6 mb-6">
            <h2 className="text-xl font-semibold mb-4">Faculty Details</h2>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-600">Name</p>
                <p className="font-medium">{selectedFacultyData.name}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Employee ID</p>
                <p className="font-medium">{selectedFacultyData.employee_id}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Department</p>
                <p className="font-medium">{selectedFacultyData.department}</p>
              </div>
              <div>
                <p className="text-sm text-gray-600">Designation</p>
                <p className="font-medium">{selectedFacultyData.designation}</p>
              </div>
            </div>
          </div>
        )}

        {loading && <p className="text-center text-gray-600">Loading balances...</p>}

        {!loading && balances.length > 0 && (
          <div className="bg-white rounded-lg shadow-lg overflow-hidden">
            <DataTable
              caption={
                selectedFacultyData
                  ? `Leave balances for ${selectedFacultyData.name}`
                  : 'Faculty leave balances'
              }
              data={balances}
              getRowKey={(balance) => balance.leave_type_id}
              tableClassName="w-full"
              theadClassName="bg-gray-50"
              tbodyClassName="divide-y divide-gray-200"
              defaultHeaderClassName="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase"
              defaultCellClassName="px-6 py-4 whitespace-nowrap"
              rowClassName=""
              columns={
                [
                  {
                    id: 'leaveType',
                    header: 'Leave Type',
                    render: (balance) => balance.name,
                  },
                  {
                    id: 'code',
                    header: 'Code',
                    render: (balance) => balance.code,
                  },
                  {
                    id: 'balance',
                    header: 'Balance',
                    render: (balance) =>
                      editMode === balance.leave_type_id ? (
                        <FormField
                          label={`New balance for ${balance.name}`}
                          hideLabel
                          type="number"
                          step="0.5"
                          className="w-24 px-2 py-1 border rounded"
                          value={newBalance}
                          onChange={(e) => setNewBalance(e.target.value)}
                        />
                      ) : (
                        balance.balance
                      ),
                  },
                  {
                    id: 'reserved',
                    header: 'Reserved',
                    render: (balance) => balance.reserved,
                  },
                  {
                    id: 'available',
                    header: 'Available',
                    render: (balance) => balance.available,
                  },
                  {
                    id: 'actions',
                    header: 'Actions',
                    render: (balance) =>
                      editMode === balance.leave_type_id ? (
                        <div className="space-y-2">
                          <FormField
                            label={`Reason for updating ${balance.name} balance`}
                            hideLabel
                            type="text"
                            placeholder="Reason (min 10 chars)"
                            aria-label={`Reason for updating ${balance.name} balance`}
                            className="w-full px-2 py-1 border rounded text-sm"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                          />
                          <div className="flex gap-2">
                            <RowActionButton
                              ariaLabel={`Save ${balance.name} balance`}
                              onClick={() => handleUpdate(balance.leave_type_id)}
                              className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700"
                            >
                              Save
                            </RowActionButton>
                            <RowActionButton
                              ariaLabel={`Cancel editing ${balance.name} balance`}
                              onClick={() => setEditMode(null)}
                              className="px-3 py-1 bg-gray-400 text-white rounded text-sm hover:bg-gray-500"
                            >
                              Cancel
                            </RowActionButton>
                          </div>
                        </div>
                      ) : (
                        <RowActionButton
                          ariaLabel={`Edit ${balance.name} balance`}
                          onClick={() => handleEdit(balance.leave_type_id, balance.balance)}
                          className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700"
                        >
                          Edit
                        </RowActionButton>
                      ),
                  },
                ] satisfies DataTableColumn<LeaveBalance>[]
              }
            />
          </div>
        )}
      </motion.div>
    </div>
  );
}
