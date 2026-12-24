import { useState, useEffect } from 'react';
import api from '../utils/api';
import { formatDateTime } from '../utils/dateFormat';
import DataTable, { RowActionButton, type DataTableColumn } from '../components/DataTable';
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
  const toast = useToast();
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
      toast.error(error.response?.data?.error || 'Failed to fetch files');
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
      toast.error('Please select a file');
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
      toast.success('File uploaded successfully');
      setShowUpload(false);
      setFileError(undefined);
      setFormData({ title: '', description: '', category_id: '', visibility: 'PRIVATE', file: null });
      fetchFiles();
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Upload failed');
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
      toast.error('Failed to preview file');
    }
  };

  const handleDelete = async (id: number, title: string) => {
    if (!confirm(`Delete "${title}"?`)) return;
    try {
      await api.delete(`/vaultify/files/${id}`);
      toast.success('File deleted successfully');
      fetchFiles();
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Failed to delete file');
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-6">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-3xl font-bold">Vaultify - Document Safe</h1>
          <button
            onClick={() => setShowUpload(!showUpload)}
            className="btn btn-primary"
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
                className="form-input"
              />
              <FormTextarea
                label="Description"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="form-input"
                rows={3}
              />
              <FormSelect
                label="Category"
                value={formData.category_id}
                onChange={(e) => setFormData({ ...formData, category_id: e.target.value })}
                labelClassName="block text-sm font-medium mb-1"
                className="form-input"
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
                className="form-input"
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
                className="form-input"
              />
              <button
                type="submit"
                disabled={uploading}
                className="btn btn-success px-6"
              >
                {uploading ? 'Uploading...' : 'Upload'}
              </button>
            </form>
          </div>
        )}

        <div className="bg-white rounded-lg shadow">
          <div className="p-4 border-b">
            <h2 id="vaultify-documents-heading" className="text-xl font-semibold">My Documents</h2>
          </div>
          <DataTable
            ariaLabelledBy="vaultify-documents-heading"
            data={files}
            getRowKey={(file) => file.id}
            loading={loading}
            loadingContent={<div className="p-8 text-center">Loading...</div>}
            hideTableWhenEmpty
            emptyState={
              <div className="p-8 text-center text-gray-500">No documents uploaded yet</div>
            }
            columns={
              [
                {
                  id: 'title',
                  header: 'Title',
                  render: (file) => (
                    <>
                      <div className="font-medium">{file.title}</div>
                      {file.description && (
                        <div className="text-sm text-gray-500">{file.description}</div>
                      )}
                    </>
                  ),
                },
                {
                  id: 'category',
                  header: 'Category',
                  cellClassName: 'px-4 py-3 text-sm',
                  render: (file) => file.category_name || '-',
                },
                {
                  id: 'file',
                  header: 'File',
                  cellClassName: 'px-4 py-3 text-sm',
                  render: (file) => file.original_filename,
                },
                {
                  id: 'size',
                  header: 'Size',
                  cellClassName: 'px-4 py-3 text-sm',
                  render: (file) => `${file.file_size_kb} KB`,
                },
                {
                  id: 'uploaded',
                  header: 'Uploaded',
                  cellClassName: 'px-4 py-3 text-sm',
                  render: (file) => formatDateTime(file.uploaded_at),
                },
                {
                  id: 'actions',
                  header: 'Actions',
                  cellClassName: 'px-4 py-3 text-sm',
                  render: (file) => (
                    <div className="flex flex-wrap items-center gap-1">
                      {(file.mime_type.includes('pdf') || file.mime_type.includes('image')) && (
                        <RowActionButton
                          ariaLabel={`Preview ${file.title}`}
                          onClick={() => handlePreview(file.id)}
                          className="text-blue-600 hover:underline"
                        >
                          Preview
                        </RowActionButton>
                      )}
                      <RowActionButton
                        ariaLabel={`Download ${file.title}`}
                        onClick={() => handleDownload(file.id)}
                        className="text-green-600 hover:underline"
                      >
                        Download
                      </RowActionButton>
                      <RowActionButton
                        ariaLabel={`Delete ${file.title}`}
                        onClick={() => handleDelete(file.id, file.title)}
                        className="text-red-600 hover:underline"
                      >
                        Delete
                      </RowActionButton>
                    </div>
                  ),
                },
              ] satisfies DataTableColumn<VaultFile>[]
            }
          />
        </div>
      </div>
  );
}
