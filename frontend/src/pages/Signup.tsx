import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import api from '../utils/api';
import StatusBanner from '../components/StatusBanner';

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
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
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
            <h2 className="text-xl sm:text-2xl font-bold mb-2 text-gray-900">Registration Submitted!</h2>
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
            <div>
              <label htmlFor="signup-name" className="block text-sm font-medium mb-1.5">Full Name</label>
              <input
                id="signup-name"
                {...register('name', { required: 'Full name is required' })}
                aria-invalid={errors.name ? 'true' : 'false'}
                aria-describedby={errors.name ? 'signup-name-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.name ? 'border-danger-500' : ''}`}
                placeholder="John Doe"
              />
              {errors.name && (
                <p id="signup-name-error" className="form-error">{errors.name.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="signup-employee-id" className="block text-sm font-medium mb-1.5">Employee ID</label>
              <input
                id="signup-employee-id"
                {...register('employee_id', { required: 'Employee ID is required' })}
                aria-invalid={errors.employee_id ? 'true' : 'false'}
                aria-describedby={errors.employee_id ? 'signup-employee-id-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.employee_id ? 'border-danger-500' : ''}`}
                placeholder="EMP001"
              />
              {errors.employee_id && (
                <p id="signup-employee-id-error" className="form-error">{errors.employee_id.message}</p>
              )}
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="signup-email" className="block text-sm font-medium mb-1.5">Email</label>
              <input
                id="signup-email"
                {...register('email', {
                  required: 'Email address is required',
                  pattern: {
                    value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                    message: 'Please enter a valid email address',
                  },
                })}
                type="email"
                aria-invalid={errors.email ? 'true' : 'false'}
                aria-describedby={errors.email ? 'signup-email-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.email ? 'border-danger-500' : ''}`}
                placeholder="john.doe@university.edu"
              />
              {errors.email && (
                <p id="signup-email-error" className="form-error">{errors.email.message}</p>
              )}
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="signup-password" className="block text-sm font-medium mb-1.5">Password</label>
              <input
                id="signup-password"
                {...register('password', {
                  required: 'Password is required',
                  minLength: {
                    value: 6,
                    message: 'Password must be at least 6 characters',
                  },
                })}
                type="password"
                aria-invalid={errors.password ? 'true' : 'false'}
                aria-describedby={errors.password ? 'signup-password-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.password ? 'border-danger-500' : ''}`}
                placeholder="Minimum 6 characters"
              />
              {errors.password && (
                <p id="signup-password-error" className="form-error">{errors.password.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="signup-faculty-type" className="block text-sm font-medium mb-1.5">Faculty Type</label>
              <select
                id="signup-faculty-type"
                {...register('faculty_type_id', { required: 'Please select a faculty type' })}
                aria-invalid={errors.faculty_type_id ? 'true' : 'false'}
                aria-describedby={errors.faculty_type_id ? 'signup-faculty-type-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.faculty_type_id ? 'border-danger-500' : ''}`}
              >
                <option value="">Select Type</option>
                {facultyTypes.map((ft: any) => (
                  <option key={ft.id} value={ft.id}>{ft.name}</option>
                ))}
              </select>
              {errors.faculty_type_id && (
                <p id="signup-faculty-type-error" className="form-error">{errors.faculty_type_id.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="signup-department" className="block text-sm font-medium mb-1.5">Department</label>
              <input
                id="signup-department"
                {...register('department', { required: 'Department is required' })}
                aria-invalid={errors.department ? 'true' : 'false'}
                aria-describedby={errors.department ? 'signup-department-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.department ? 'border-danger-500' : ''}`}
                placeholder="Computer Science"
              />
              {errors.department && (
                <p id="signup-department-error" className="form-error">{errors.department.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="signup-designation" className="block text-sm font-medium mb-1.5">Designation</label>
              <input
                id="signup-designation"
                {...register('designation', { required: 'Designation is required' })}
                aria-invalid={errors.designation ? 'true' : 'false'}
                aria-describedby={errors.designation ? 'signup-designation-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.designation ? 'border-danger-500' : ''}`}
                placeholder="Assistant Professor"
              />
              {errors.designation && (
                <p id="signup-designation-error" className="form-error">{errors.designation.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="signup-doj" className="block text-sm font-medium mb-1.5">Date of Joining</label>
              <input
                id="signup-doj"
                {...register('doj', { required: 'Date of joining is required' })}
                type="date"
                aria-invalid={errors.doj ? 'true' : 'false'}
                aria-describedby={errors.doj ? 'signup-doj-error' : undefined}
                className={`w-full px-3 sm:px-4 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm sm:text-base ${errors.doj ? 'border-danger-500' : ''}`}
              />
              {errors.doj && (
                <p id="signup-doj-error" className="form-error">{errors.doj.message}</p>
              )}
            </div>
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
    </div>
  );
}
