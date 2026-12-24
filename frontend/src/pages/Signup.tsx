import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import api from '../utils/api';
import { FormField, FormSelect } from '../components/form';
import AuthLayout from '../components/AuthLayout';

export default function Signup() {
  const { register, handleSubmit } = useForm();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [facultyTypes, setFacultyTypes] = useState([]);

  useEffect(() => {
    api.get('/auth/faculty-types').then((res) => setFacultyTypes(res.data));
  }, []);

  const onSubmit = async (data: any) => {
    try {
      await api.post('/auth/register', data);
      setSuccess(true);
      setTimeout(() => navigate('/login'), 3000);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Registration failed');
    }
  };

  if (success) {
    return (
      <AuthLayout className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="bg-white p-6 sm:p-8 rounded-2xl shadow-xl max-w-md text-center"
        >
          <div className="text-green-500 text-5xl sm:text-6xl mb-4">✓</div>
          <h1 className="text-xl sm:text-2xl font-bold mb-2">Registration Submitted!</h1>
          <p className="text-sm sm:text-base text-gray-600">Your account is pending admin approval. You'll be notified once approved.</p>
        </motion.div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="bg-white p-5 sm:p-8 rounded-2xl shadow-xl w-full max-w-2xl my-4"
      >
        <h1 className="text-2xl sm:text-3xl font-bold text-center mb-4 sm:mb-6 text-gray-800">Faculty Registration</h1>
        <form onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <FormField
            {...register('name')}
            label="Full Name"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            autoComplete="name"
            placeholder="John Doe"
            required
          />
          <FormField
            {...register('employee_id')}
            label="Employee ID"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            placeholder="EMP001"
            required
          />
          <FormField
            {...register('email')}
            label="Email"
            type="email"
            autoComplete="email"
            containerClassName="sm:col-span-2"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            placeholder="john.doe@university.edu"
            required
          />
          <FormField
            {...register('password')}
            label="Password"
            type="password"
            autoComplete="new-password"
            containerClassName="sm:col-span-2"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            placeholder="Minimum 6 characters"
            required
          />
          <FormSelect
            {...register('faculty_type_id')}
            label="Faculty Type"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            required
          >
            <option value="">Select Type</option>
            {facultyTypes.map((ft: any) => (
              <option key={ft.id} value={ft.id}>{ft.name}</option>
            ))}
          </FormSelect>
          <FormField
            {...register('department')}
            label="Department"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            placeholder="Computer Science"
            required
          />
          <FormField
            {...register('designation')}
            label="Designation"
            autoComplete="organization-title"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            placeholder="Assistant Professor"
            required
          />
          <FormField
            {...register('doj')}
            label="Date of Joining"
            type="date"
            labelClassName="block text-sm font-medium mb-1.5"
            className="w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base"
            required
          />
          {error && <p className="sm:col-span-2 text-red-500 text-sm bg-red-50 p-3 rounded">{error}</p>}
          <button type="submit" className="sm:col-span-2 bg-blue-600 text-white py-2.5 sm:py-3 rounded-lg hover:bg-blue-700 transition font-medium text-sm sm:text-base">
            Register
          </button>
        </form>
        <p className="text-center mt-4 sm:mt-6 text-xs sm:text-sm text-gray-600">
          Already have an account? <Link to="/login" className="text-blue-600 hover:underline font-medium">Login</Link>
        </p>
      </motion.div>
    </AuthLayout>
  );
}
