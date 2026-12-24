import { useState, useEffect } from 'react';
import api from '../utils/api';
import { useNavigate } from 'react-router-dom';
import { useToast } from '../components/ToastProvider';
import { FormField, FormSelect } from '../components/form';

export default function AdminCreateUser() {
  const navigate = useNavigate();
  const toast = useToast();
  const [facultyTypes, setFacultyTypes] = useState<any[]>([]);
  const [formData, setFormData] = useState({
    employee_id: '',
    name: '',
    email: '',
    password: '',
    department: '',
    designation: '',
    joining_date: '',
    faculty_type_id: '',
    role: 'FACULTY'
  });

  useEffect(() => {
    fetchFacultyTypes();
  }, []);

  const fetchFacultyTypes = async () => {
    try {
      const { data } = await api.get('/auth/faculty-types');
      setFacultyTypes(data);
    } catch (error) {
      console.error('Failed to fetch faculty types', error);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/admin/users', formData);
      toast.success('User created successfully');
      navigate('/admin/users');
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Failed to create user');
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  return (
    <div className="p-6 max-w-2xl mx-auto">
      <h1 className="text-3xl font-bold mb-6">Create New User</h1>

      <form onSubmit={handleSubmit} className="bg-white rounded-lg shadow p-6 space-y-4">
        <FormField
          label="Employee ID *"
          type="text"
          name="employee_id"
          value={formData.employee_id}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Full Name *"
          type="text"
          name="name"
          value={formData.name}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Email *"
          type="email"
          name="email"
          value={formData.email}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Password *"
          type="password"
          name="password"
          value={formData.password}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Department *"
          type="text"
          name="department"
          value={formData.department}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Designation *"
          type="text"
          name="designation"
          value={formData.designation}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormField
          label="Joining Date *"
          type="date"
          name="joining_date"
          value={formData.joining_date}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        />

        <FormSelect
          label="Faculty Type *"
          name="faculty_type_id"
          value={formData.faculty_type_id}
          onChange={handleChange}
          required
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        >
          <option value="">Select Faculty Type</option>
          {facultyTypes.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name} ({type.category})
            </option>
          ))}
        </FormSelect>

        <FormSelect
          label="Role *"
          name="role"
          value={formData.role}
          onChange={handleChange}
          labelClassName="block text-sm font-medium mb-1"
          className="form-input px-4"
        >
          <option value="FACULTY">Faculty</option>
          <option value="HOD">HOD</option>
          <option value="ADMIN">Admin</option>
        </FormSelect>

        <div className="flex gap-4 pt-4">
          <button
            type="submit"
            className="btn btn-primary flex-1 px-6"
          >
            Create User
          </button>
          <button
            type="button"
            onClick={() => navigate('/admin/users')}
            className="btn btn-secondary flex-1 px-6"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
