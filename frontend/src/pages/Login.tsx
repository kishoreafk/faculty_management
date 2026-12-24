import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { motion } from 'framer-motion';
import api from '../utils/api';
import StatusBanner from '../components/StatusBanner';

interface LoginFormValues {
  email: string;
  password: string;
}

export default function Login() {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormValues>({ shouldFocusError: false });
  const [error, setError] = useState('');

  useEffect(() => {
    const savedError = localStorage.getItem('loginError');
    if (savedError) {
      setError(savedError);
      localStorage.removeItem('loginError');
    }
  }, []);

  const onSubmit = async (data: LoginFormValues) => {
    setError('');
    try {
      const res = await api.post('/auth/login', data);
      if (res.data.accessToken) {
        localStorage.setItem('accessToken', res.data.accessToken);
        window.location.href = '/dashboard';
      }
    } catch (err: any) {
      const errorMsg = err.response?.data?.error || 'Login failed';
      setError(errorMsg);
    }
  };

  const onInvalid = () => {
    setError('Please fix the highlighted errors before signing in.');
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary-50 via-accent-50 to-secondary-100 p-4 relative overflow-hidden">
      {/* Background Pattern */}
      <div className="absolute inset-0 opacity-5">
        <div className="absolute top-20 left-20 w-32 h-32 bg-primary-500 rounded-full blur-3xl"></div>
        <div className="absolute bottom-20 right-20 w-40 h-40 bg-accent-500 rounded-full blur-3xl"></div>
        <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-48 h-48 bg-secondary-500 rounded-full blur-3xl"></div>
      </div>

      <motion.div
        initial={{ opacity: 0, y: 30, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: "easeOut" }}
        className="glass p-8 sm:p-10 rounded-3xl shadow-large w-full max-w-md relative z-10"
      >
        {/* Logo/Icon */}
        <motion.div
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          transition={{ delay: 0.2, type: "spring", stiffness: 200 }}
          className="flex justify-center mb-6"
        >
          <div className="w-16 h-16 gradient-bg-primary rounded-2xl flex items-center justify-center shadow-medium">
            <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.746 0 3.332.477 4.5 1.253v13C19.832 18.477 18.246 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
            </svg>
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
        >
          <h1 className="text-2xl sm:text-3xl font-bold text-center mb-2 text-secondary-900">Welcome Back</h1>
          <p className="text-center text-secondary-600 mb-8">Sign in to your faculty portal</p>
        </motion.div>

        <motion.form
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.4 }}
          onSubmit={handleSubmit(onSubmit, onInvalid)}
          noValidate
          className="space-y-6"
        >
          <div>
            <label htmlFor="login-email" className="form-label">Email Address</label>
            <input
              id="login-email"
              {...register('email', {
                required: 'Email address is required',
                pattern: {
                  value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
                  message: 'Please enter a valid email address',
                },
              })}
              type="email"
              aria-invalid={errors.email ? 'true' : 'false'}
              aria-describedby={errors.email ? 'login-email-error' : undefined}
              className={`form-input ${errors.email ? 'border-danger-500' : ''}`}
              placeholder="your.email@university.edu"
            />
            {errors.email && (
              <p id="login-email-error" className="form-error">{errors.email.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="login-password" className="form-label">Password</label>
            <input
              id="login-password"
              {...register('password', { required: 'Password is required' })}
              type="password"
              aria-invalid={errors.password ? 'true' : 'false'}
              aria-describedby={errors.password ? 'login-password-error' : undefined}
              className={`form-input ${errors.password ? 'border-danger-500' : ''}`}
              placeholder="Enter your password"
            />
            {errors.password && (
              <p id="login-password-error" className="form-error">{errors.password.message}</p>
            )}
          </div>

          <StatusBanner variant="error" message={error} />

          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            type="submit"
            className="btn btn-primary w-full py-3 text-base font-semibold shadow-medium hover:shadow-large"
          >
            Sign In
          </motion.button>
        </motion.form>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.6 }}
          className="text-center mt-8"
        >
          <p className="text-sm text-secondary-600">
            New faculty?{' '}
            <a href="/signup" className="text-primary-600 hover:text-primary-700 font-semibold hover:underline transition-colors">
              Create an account
            </a>
          </p>
        </motion.div>
      </motion.div>
    </div>
  );
}
