import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import api from '../utils/api';
import StatusBanner from '../components/StatusBanner';
import { FormField, FormSelect } from '../components/form';
import AuthLayout from '../components/AuthLayout';

interface SignupFormValues {
  name: string;
  employee_id: string;
  email: string;
  password: string;
  faculty_type_id: string;
  department: string;
  designation: string;
  doj: string;
}

export default function Signup() {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SignupFormValues>({ shouldFocusError: false });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [facultyTypes, setFacultyTypes] = useState([]);

  useEffect(() => {
    api.get('/auth/faculty-types').then((res) => setFacultyTypes(res.data));
  }, []);

  const onSubmit = async (data: SignupFormValues) => {
    setError('');
    try {
      await api.post('/auth/register', data);
      setSuccess(true);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Registration failed');
    }
  };

  const onInvalid = () => {
    setError('Please fix the highlighted errors before registering.');
  };

  return (
    <AuthLayout className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={success ? 'w-full max-w-md' : 'sr-only'}
      >
        {success && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-white p-6 sm:p-8 rounded-2xl shadow-xl text-center"
          >
            <div className="text-green-500 text-5xl sm:text-6xl mb-4" aria-hidden="true">✓</div>
            <h1 className="text-xl sm:text-2xl font-bold mb-2 text-gray-900">Registration Submitted!</h1>
            <p className="text-sm sm:text-base text-gray-600 mb-6">
              Your account is pending admin approval. You'll be notified once approved.
            </p>
            <Link
              to="/login"
              className="inline-block w-full bg-blue-600 text-white py-2.5 px-4 rounded-lg hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition font-medium text-sm sm:text-base"
            >
              Continue to Login
            </Link>
          </motion.div>
        )}
      </div>

      {!success && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white p-5 sm:p-8 rounded-2xl shadow-xl w-full max-w-2xl my-4"
        >
          <h1 className="text-2xl sm:text-3xl font-bold text-center mb-4 sm:mb-6 text-gray-800">Faculty Registration</h1>
          <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            <FormField
              id="signup-name"
              {...register('name', { required: 'Full name is required' })}
              label="Full Name"
              autoComplete="name"
              aria-invalid={errors.name ? 'true' : 'false'}
              error={errors.name?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.name ? 'border-danger-500' : ''}`}
              placeholder="John Doe"
            />
            <FormField
              id="signup-employee-id"
              {...register('employee_id', { required: 'Employee ID is required' })}
              label="Employee ID"
              aria-invalid={errors.employee_id ? 'true' : 'false'}
              error={errors.employee_id?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.employee_id ? 'border-danger-500' : ''}`}
              placeholder="EMP001"
            />
            <FormField
              id="signup-email"
              {...register('email', {
                required: 'Email address is required',
                pattern: {
                  value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                  message: 'Please enter a valid email address',
                },
              })}
              label="Email"
              type="email"
              autoComplete="email"
              aria-invalid={errors.email ? 'true' : 'false'}
              error={errors.email?.message}
              containerClassName="sm:col-span-2"
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.email ? 'border-danger-500' : ''}`}
              placeholder="john.doe@university.edu"
            />
            <FormField
              id="signup-password"
              {...register('password', {
                required: 'Password is required',
                minLength: {
                  value: 6,
                  message: 'Password must be at least 6 characters',
                },
              })}
              label="Password"
              type="password"
              autoComplete="new-password"
              aria-invalid={errors.password ? 'true' : 'false'}
              error={errors.password?.message}
              containerClassName="sm:col-span-2"
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.password ? 'border-danger-500' : ''}`}
              placeholder="Minimum 6 characters"
            />
            <FormSelect
              id="signup-faculty-type"
              {...register('faculty_type_id', { required: 'Please select a faculty type' })}
              label="Faculty Type"
              aria-invalid={errors.faculty_type_id ? 'true' : 'false'}
              error={errors.faculty_type_id?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.faculty_type_id ? 'border-danger-500' : ''}`}
            >
              <option value="">Select Type</option>
              {facultyTypes.map((ft: any) => (
                <option key={ft.id} value={ft.id}>{ft.name}</option>
              ))}
            </FormSelect>
            <FormField
              id="signup-department"
              {...register('department', { required: 'Department is required' })}
              label="Department"
              aria-invalid={errors.department ? 'true' : 'false'}
              error={errors.department?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.department ? 'border-danger-500' : ''}`}
              placeholder="Computer Science"
            />
            <FormField
              id="signup-designation"
              {...register('designation', { required: 'Designation is required' })}
              label="Designation"
              autoComplete="organization-title"
              aria-invalid={errors.designation ? 'true' : 'false'}
              error={errors.designation?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.designation ? 'border-danger-500' : ''}`}
              placeholder="Assistant Professor"
            />
            <FormField
              id="signup-doj"
              {...register('doj', { required: 'Date of joining is required' })}
              label="Date of Joining"
              type="date"
              aria-invalid={errors.doj ? 'true' : 'false'}
              error={errors.doj?.message}
              labelClassName="block text-sm font-medium mb-1.5"
              className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.doj ? 'border-danger-500' : ''}`}
            />
            <StatusBanner variant="error" message={error} className="sm:col-span-2" />
            <button type="submit" className="sm:col-span-2 bg-blue-600 text-white py-2.5 sm:py-3 rounded-lg hover:bg-blue-700 transition font-medium text-sm sm:text-base">
              Register
            </button>
          </form>
          <p className="text-center mt-4 sm:mt-6 text-xs sm:text-sm text-gray-600">
            Already have an account? <Link to="/login" className="text-blue-600 hover:underline font-medium">Login</Link>
          </p>
        </motion.div>
      )}
    </AuthLayout>
  );
}
