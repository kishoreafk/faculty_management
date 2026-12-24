import { useState, useEffect } from 'react';
import api from '../utils/api';
import { formatDateTime } from '../utils/dateFormat';
import { FormField, FormSelect, FormTextarea } from '../components/form';
import {
  ALLOWED_UPLOAD_ACCEPT,
  UPLOAD_GUIDANCE_TEXT,
  validateClientUploadFile,
} from '../utils/uploadConstraints';

interface VaultFile {
  id: number;
  title: string;
  description: string;
  original_filename: string;
  file_size_kb: number;
  mime_type: string;
  uploaded_at: string;
  visibility: string;
  category_name: string;
}

interface Category {
  id: number;
  name: string;
  description: string;
}

export default function Vaultify() {
  const [files, setFiles] = useState<VaultFile[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    category_id: '',
    visibility: 'PRIVATE',
    file: null as File | null
  });

  useEffect(() => {
    fetchFiles();
    fetchCategories();
  }, []);

  const fetchFiles = async () => {
    setLoading(true);
    try {
      const res = await api.get('/vaultify/my');
      setFiles(res.data.files);
    } catch (error: any) {
      alert(error.response?.data?.error || 'Failed to fetch files');
    } finally {
      setLoading(false);
    }
  };

  const fetchCategories = async () => {
    try {
      const res = await api.get('/vaultify/categories');
      setCategories(res.data);
    } catch (error) {
      console.error('Failed to fetch categories');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0] || null;
    if (!selectedFile) {
      setFileError(undefined);
      setFormData({ ...formData, file: null });
      return;
    }

    const validationError = validateClientUploadFile(selectedFile);
    if (validationError) {
      setFileError(validationError);
      setFormData({ ...formData, file: null });
      e.target.value = '';
      return;
    }

    setFileError(undefined);
    setFormData({ ...formData, file: selectedFile });
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.file) {
      alert('Please select a file');
      return;
    }

    const validationError = validateClientUploadFile(formData.file);
    if (validationError) {
      setFileError(validationError);
      return;
    }

    setUploading(true);
    const data = new FormData();
    data.append('file', formData.file);
    data.append('title', formData.title);
    data.append('description', formData.description);
    data.append('category_id', formData.category_id);
    data.append('visibility', formData.visibility);

    try {
      await api.post('/vaultify/upload', data, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      alert('File uploaded successfully');
      setShowUpload(false);
      setFileError(undefined);
      setFormData({ title: '', description: '', category_id: '', visibility: 'PRIVATE', file: null });
      fetchFiles();
    } catch (error: any) {
      alert(error.response?.data?.error || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = (id: number) => {
    window.open(`${api.defaults.baseURL}/vaultify/files/${id}/download`, '_blank');
  };

  const handlePreview = async (id: number) => {
    try {
      const token = localStorage.getItem('accessToken');
      const res = await fetch(`/api/vaultify/files/${id}/preview`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (error) {
      alert('Failed to preview file');
    }
  };

  const handleDelete = async (id: number, title: string) => {
    if (!confirm(`Delete "${title}"?`)) return;
    try {
      await api.delete(`/vaultify/files/${id}`);
      alert('File deleted successfully');
      fetchFiles();
    } catch (error: any) {
      alert(error.response?.data?.error || 'Failed to delete file');
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-6">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-3xl font-bold">Vaultify - Document Safe</h1>
          <button
            onClick={() => setShowUpload(!showUpload)}
            className="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700"
          >
            {showUpload ? 'Cancel' : 'Upload Document'}
          </button>
        </div>

        {showUpload && (
          <div className="bg-white p-6 rounded-lg shadow mb-6">
            <h2 className="text-xl font-semibold mb-4">Upload New Document</h2>
            <form onSubmit={handleUpload} className="space-y-4">
              <FormField
                label="Title *"
                type="text"
                required
                value={formData.title}
                onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="w-full border rounded px-3 py-2"
              />
              <FormTextarea
                label="Description"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="w-full border rounded px-3 py-2"
                rows={3}
              />
              <FormSelect
                label="Category"
                value={formData.category_id}
                onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="w-full border rounded px-3 py-2"
              >
                <option value="">Select Category</option>
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </FormSelect>
              <FormSelect
                label="Visibility"
                value={formData.visibility}
                onChange={(e) => setFormData({ ...formData, visibility: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="w-full border rounded px-3 py-2"
              >
                <option value="PRIVATE">Private</option>
                <option value="DEPARTMENT">Department</option>
                <option value="PUBLIC">Public</option>
              </FormSelect>
              <FormField
                label="File *"
                type="file"
                required
                accept={ALLOWED_UPLOAD_ACCEPT}
                onChange={handleFileChange}
                labelClassName="block text-sm font-medium mb-1"
                className="w-full border rounded px-3 py-2"
                helperText={<p className="mt-1 text-xs text-gray-500">{UPLOAD_GUIDANCE_TEXT}</p>}
                error={fileError}
              />
              <button
                type="submit"
                disabled={uploading}
                className="bg-green-600 text-white px-6 py-2 rounded hover:bg-green-700 disabled:bg-gray-400"
              >
                {uploading ? 'Uploading...' : 'Upload'}
              </button>
            </form>
          </div>
        )}

        <div className="bg-white rounded-lg shadow">
          <div className="p-4 border-b">
            <h2 className="text-xl font-semibold">My Documents</h2>
          </div>
          {loading ? (
            <div className="p-8 text-center">Loading...</div>
          ) : files.length === 0 ? (
            <div className="p-8 text-center text-gray-500">No documents uploaded yet</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-sm font-medium">Title</th>
                    <th className="px-4 py-3 text-left text-sm font-medium">Category</th>
                    <th className="px-4 py-3 text-left text-sm font-medium">File</th>
                    <th className="px-4 py-3 text-left text-sm font-medium">Size</th>
                    <th className="px-4 py-3 text-left text-sm font-medium">Uploaded</th>
                    <th className="px-4 py-3 text-left text-sm font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {files.map(file => (
                    <tr key={file.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3">
                        <div className="font-medium">{file.title}</div>
                        {file.description && (
                          <div className="text-sm text-gray-500">{file.description}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm">{file.category_name || '-'}</td>
                      <td className="px-4 py-3 text-sm">{file.original_filename}</td>
                      <td className="px-4 py-3 text-sm">{file.file_size_kb} KB</td>
                      <td className="px-4 py-3 text-sm">{formatDateTime(file.uploaded_at)}</td>
                      <td className="px-4 py-3 text-sm space-x-2">
                        {(file.mime_type.includes('pdf') || file.mime_type.includes('image')) && (
                          <button
                            onClick={() => handlePreview(file.id)}
                            className="text-blue-600 hover:underline"
                          >
                            Preview
                          </button>
                        )}
                        <button
                          onClick={() => handleDownload(file.id)}
                          className="text-green-600 hover:underline"
                        >
                          Download
                        </button>
                        <button
                          onClick={() => handleDelete(file.id, file.title)}
                          className="text-red-600 hover:underline"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
  );
}
