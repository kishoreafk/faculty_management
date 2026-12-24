import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import api from '../utils/api';
import StatusBanner from './StatusBanner';
import { useToast } from './ToastProvider';
import { FormCheckbox, FormField, FormSelect, FormTextarea } from './form';

interface LeaveFormProps {
  onSuccess: () => void;
  userProfile: any;
}

interface LeaveFormValues {
  leave_type_id: string;
  leave_category: string;
  start_date: string;
  end_date: string;
  total_days: number;
  contact_during_leave: string;
  reason: string;
  is_during_exam: boolean;
  remarks: string;
  confirm_accuracy: boolean;
}

export default function LeaveApplicationForm({ onSuccess, userProfile }: LeaveFormProps) {
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<LeaveFormValues>({
    shouldFocusError: false,
    defaultValues: {
      leave_category: 'FULL_DAY',
    },
  });
  const toast = useToast();
  const [balances, setBalances] = useState<any[]>([]);
  const [alternateFaculty, setAlternateFaculty] = useState<any[]>([]);
  const [adjustments, setAdjustments] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState('');

  const startDate = watch('start_date');
  const endDate = watch('end_date');
  const selectedLeaveType = watch('leave_type_id');

  const isTeachingFaculty = userProfile?.faculty_category === 'Teaching';

  useEffect(() => {
    loadBalances();
    if (isTeachingFaculty) {
      loadAlternateFaculty();
    }
  }, []);

  useEffect(() => {
    if (startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);
      const days = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
      setValue('total_days', days > 0 ? days : 0);
    }
  }, [startDate, endDate, setValue]);

  const loadBalances = async () => {
    try {
      const res = await api.get('/leave/balance');
      setBalances(res.data);
    } catch (err) {
      console.error('Failed to load balances', err);
    }
  };

  const loadAlternateFaculty = async () => {
    try {
      const res = await api.get('/leave/alternate-faculty', {
        params: { department: userProfile?.department }
      });
      setAlternateFaculty(res.data);
    } catch (err) {
      console.error('Failed to load alternate faculty', err);
    }
  };

  const addAdjustment = () => {
    setFormError('');
    setAdjustments([...adjustments, {
      date: '',
      period: '',
      subject: '',
      class_section: '',
      room_no: '',
      alternate_faculty_id: '',
      remarks: ''
    }]);
  };

  const removeAdjustment = (index: number) => {
    setAdjustments(adjustments.filter((_, i) => i !== index));
  };

  const updateAdjustment = (index: number, field: string, value: any) => {
    const updated = [...adjustments];
    updated[index] = { ...updated[index], [field]: value };
    setAdjustments(updated);
  };

  const onSubmit = async (data: LeaveFormValues) => {
    setFormError('');
    try {
      setLoading(true);
      
      if (isTeachingFaculty && adjustments.length === 0) {
        setFormError('Teaching faculty must provide alternate arrangements');
        return;
      }

      if (isTeachingFaculty) {
        const hasIncompleteAdjustment = adjustments.some(
          (adj) =>
            !adj.date ||
            !adj.period?.trim() ||
            !adj.subject?.trim() ||
            !adj.class_section?.trim() ||
            !adj.alternate_faculty_id
        );
        if (hasIncompleteAdjustment) {
          setFormError('Please complete all required fields for each alternate faculty arrangement.');
          return;
        }
      }

      const { confirm_accuracy: _confirmAccuracy, ...leaveData } = data;
      const payload = {
        ...leaveData,
        adjustments: isTeachingFaculty ? adjustments : []
      };

      await api.post('/leave/apply', payload);
      toast.success('Leave application submitted successfully');
      reset();
      setAdjustments([]);
      onSuccess();
    } catch (err: any) {
      setFormError(err.response?.data?.error || 'Failed to apply leave');
    } finally {
      setLoading(false);
    }
  };

  const onInvalid = () => {
    setFormError('Please fix the highlighted errors before submitting your leave application.');
  };

  const selectedBalance = balances.find(b => b.leave_type_id == selectedLeaveType);

  return (
    <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate className="space-y-6">
      <StatusBanner variant="error" message={formError} onDismiss={() => setFormError('')} />

      {/* Faculty Info - Auto-filled */}
      <div className="bg-gray-50 p-4 rounded-lg">
        <h3 className="font-semibold mb-3">Faculty Information</h3>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div><span className="text-gray-600">Name:</span> <span className="font-medium">{userProfile?.name}</span></div>
          <div><span className="text-gray-600">Employee ID:</span> <span className="font-medium">{userProfile?.employee_id}</span></div>
          <div><span className="text-gray-600">Department:</span> <span className="font-medium">{userProfile?.department}</span></div>
          <div><span className="text-gray-600">Designation:</span> <span className="font-medium">{userProfile?.designation}</span></div>
        </div>
      </div>

      {/* Leave Details */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormSelect
          id="leave-type"
          {...register('leave_type_id', { required: 'Please select a leave type' })}
          label="Leave Type *"
          aria-invalid={errors.leave_type_id ? 'true' : 'false'}
          error={errors.leave_type_id?.message}
          labelClassName="block text-sm font-medium mb-1"
          className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none ${errors.leave_type_id ? 'border-danger-500' : ''}`}
          helperText={
            <div aria-live="polite" aria-atomic="true" className="mt-1">
              {selectedBalance && (
                <p className="text-xs text-gray-500">
                  Balance: {selectedBalance.balance?.toFixed(1)} | Reserved: {selectedBalance.reserved?.toFixed(1)}
                </p>
              )}
            </div>
          }
        >
          <option value="">Select Leave Type</option>
          {balances.map((b: any) => (
            <option key={b.leave_type_id} value={b.leave_type_id}>
              {b.name} (Available: {b.available?.toFixed(1)} days)
            </option>
          ))}
        </FormSelect>

        <FormSelect
          id="leave-category"
          {...register('leave_category')}
          label="Leave Category"
          labelClassName="block text-sm font-medium mb-1"
          className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
        >
          <option value="FULL_DAY">Full Day</option>
          <option value="HALF_DAY">Half Day</option>
          <option value="HOURLY">Hourly</option>
        </FormSelect>

        <FormField
          id="leave-start-date"
          {...register('start_date', { required: 'Start date is required' })}
          label="Start Date *"
          type="date"
          min={new Date().toISOString().split('T')[0]}
          aria-invalid={errors.start_date ? 'true' : 'false'}
          error={errors.start_date?.message}
          labelClassName="block text-sm font-medium mb-1"
          className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none ${errors.start_date ? 'border-danger-500' : ''}`}
        />

        <FormField
          id="leave-end-date"
          {...register('end_date', {
            required: 'End date is required',
            validate: (value) =>
              !startDate || value >= startDate || 'End date cannot be earlier than start date',
          })}
          label="End Date *"
          type="date"
          min={startDate || new Date().toISOString().split('T')[0]}
          aria-invalid={errors.end_date ? 'true' : 'false'}
          error={errors.end_date?.message}
          labelClassName="block text-sm font-medium mb-1"
          className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none ${errors.end_date ? 'border-danger-500' : ''}`}
        />

        <FormField
          id="leave-total-days"
          {...register('total_days')}
          label="Total Days *"
          type="number"
          step="0.5"
          labelClassName="block text-sm font-medium mb-1"
          className="w-full px-4 py-2 border rounded-lg bg-gray-50"
          readOnly
        />

        <FormField
          id="leave-contact"
          {...register('contact_during_leave')}
          label="Contact During Leave"
          type="text"
          placeholder="Phone/Email"
          labelClassName="block text-sm font-medium mb-1"
          className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
        />
      </div>

      <FormTextarea
        id="leave-reason"
        {...register('reason', { required: 'Reason for leave is required' })}
        label="Reason for Leave *"
        rows={3}
        aria-invalid={errors.reason ? 'true' : 'false'}
        error={errors.reason?.message}
        labelClassName="block text-sm font-medium mb-1"
        className={`w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none ${errors.reason ? 'border-danger-500' : ''}`}
        placeholder="Provide detailed justification"
      />

      <FormCheckbox
        id="leave-during-exam"
        {...register('is_during_exam')}
        label="Leave overlaps with exam duty or academic event"
        containerClassName="flex items-center"
        className="mr-2"
        labelClassName="text-sm"
      />

      <FormTextarea
        id="leave-remarks"
        {...register('remarks')}
        label="Additional Remarks"
        rows={2}
        labelClassName="block text-sm font-medium mb-1"
        className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
        placeholder="Optional notes"
      />

      {/* Alternate Faculty Assignment - Teaching Staff Only */}
      {isTeachingFaculty && (
        <div className="border-t pt-6">
          <div className="flex justify-between items-center mb-4">
            <h3 className="font-semibold text-lg">Alternate Faculty Assignment *</h3>
            <button type="button" onClick={addAdjustment} className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 text-sm">
              + Add Adjustment
            </button>
          </div>

          {adjustments.length === 0 && (
            <p className="text-sm text-gray-500 italic">No adjustments added. Click "Add Adjustment" to assign alternate faculty for your classes.</p>
          )}

          {adjustments.map((adj, index) => (
            <fieldset key={index} className="bg-gray-50 p-4 rounded-lg mb-4 relative border-0">
              <legend className="text-sm font-semibold text-gray-700 float-left w-full mb-3 pr-8">
                Alternate Faculty Assignment {index + 1}
              </legend>
              <button
                type="button"
                onClick={() => removeAdjustment(index)}
                aria-label={`Remove Alternate Faculty Assignment ${index + 1}`}
                className="absolute top-2 right-2 text-red-600 hover:text-red-800 font-bold"
              >
                ✕
              </button>

              <div className="clear-both grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField
                  label="Date *"
                  type="date"
                  value={adj.date}
                  onChange={(e) => updateAdjustment(index, 'date', e.target.value)}
                  min={startDate}
                  max={endDate}
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                  required
                />

                <FormField
                  label="Period/Time *"
                  type="text"
                  value={adj.period}
                  onChange={(e) => updateAdjustment(index, 'period', e.target.value)}
                  placeholder="e.g., 10:00-11:00"
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                  required
                />

                <FormField
                  label="Subject Code *"
                  type="text"
                  value={adj.subject}
                  onChange={(e) => updateAdjustment(index, 'subject', e.target.value)}
                  placeholder="e.g., CS-301"
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                  required
                />

                <FormField
                  label="Class/Section *"
                  type="text"
                  value={adj.class_section}
                  onChange={(e) => updateAdjustment(index, 'class_section', e.target.value)}
                  placeholder="e.g., CSE - III Year A"
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                  required
                />

                <FormField
                  label="Room No."
                  type="text"
                  value={adj.room_no}
                  onChange={(e) => updateAdjustment(index, 'room_no', e.target.value)}
                  placeholder="e.g., Lab-201"
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                />

                <FormSelect
                  label="Alternate Faculty *"
                  value={adj.alternate_faculty_id}
                  onChange={(e) => updateAdjustment(index, 'alternate_faculty_id', e.target.value)}
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                  required
                >
                  <option value="">Select Faculty</option>
                  {alternateFaculty.map((f: any) => (
                    <option key={f.id} value={f.id}>{f.name} ({f.designation})</option>
                  ))}
                </FormSelect>

                <FormField
                  label="Remarks"
                  type="text"
                  value={adj.remarks}
                  onChange={(e) => updateAdjustment(index, 'remarks', e.target.value)}
                  placeholder="Additional notes"
                  containerClassName="md:col-span-3"
                  labelClassName="block text-sm font-medium mb-1"
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
            </fieldset>
          ))}
        </div>
      )}

      {/* Acknowledgement */}
      <FormCheckbox
        id="leave-confirm-accuracy"
        {...register('confirm_accuracy', {
          required: 'Please confirm that all information provided is accurate',
        })}
        label="I confirm that all information provided is correct and accurate. *"
        aria-invalid={errors.confirm_accuracy ? 'true' : 'false'}
        error={errors.confirm_accuracy?.message}
        containerClassName="flex items-start"
        className="mt-1 mr-2"
        labelClassName="text-sm"
      />

      <button type="submit" disabled={loading} className="w-full bg-blue-600 text-white py-3 rounded-lg hover:bg-blue-700 transition font-medium disabled:bg-gray-400">
        {loading ? 'Submitting...' : 'Submit Leave Application'}
      </button>
    </form>
  );
}
