import {
  createSubmissionSchema,
  listSubmissionFiltersSchema,
  requestTemplateUploadSchema,
  updateSubmissionSchema,
} from '../smartFormValidation';

const VALID_UUID = '11111111-2222-4333-8444-555555555555';

describe('smartFormValidation', () => {
  describe('requestTemplateUploadSchema', () => {
    it('accepts valid PDF upload request with AcroForm descriptors', () => {
      const parsed = requestTemplateUploadSchema.parse({
        title: 'PEI Escolar 2026',
        sourceFilename: 'pei-2026.pdf',
        sourceMime: 'application/pdf',
        pageCount: 6,
        sizeBytes: 1024 * 1024,
        acroformFields: [
          {
            name: 'student_name',
            type: 'text',
            page: 1,
            rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.04 },
          },
        ],
      });

      expect(parsed.pageCount).toBe(6);
      expect(parsed.acroformFields).toHaveLength(1);
    });

    it('accepts image upload with default pageCount = 1', () => {
      const parsed = requestTemplateUploadSchema.parse({
        title: 'Anamnese Foto',
        sourceFilename: 'foto.jpg',
        sourceMime: 'image/jpeg; charset=utf-8',
        sizeBytes: 1024 * 1024,
      });
      expect(parsed.pageCount).toBe(1);
    });

    it('rejects unsupported MIME types', () => {
      expect(() =>
        requestTemplateUploadSchema.parse({
          title: 'Doc',
          sourceFilename: 'form.docx',
          sourceMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          pageCount: 1,
        }),
      ).toThrow();
    });

    it('requires sizeBytes (non-null, positive)', () => {
      const base = { title: 'Form', sourceFilename: 'f.pdf', sourceMime: 'application/pdf', pageCount: 1 };
      expect(() => requestTemplateUploadSchema.parse(base)).toThrow();
      expect(() => requestTemplateUploadSchema.parse({ ...base, sizeBytes: null })).toThrow();
      expect(() => requestTemplateUploadSchema.parse({ ...base, sizeBytes: 0 })).toThrow();
    });

    it('rejects pageCount > 15 or sizeBytes > 25MB', () => {
      expect(() =>
        requestTemplateUploadSchema.parse({
          title: 'Too long',
          sourceFilename: 'big.pdf',
          sourceMime: 'application/pdf',
          pageCount: 16,
        }),
      ).toThrow();

      expect(() =>
        requestTemplateUploadSchema.parse({
          title: 'Too heavy',
          sourceFilename: 'big.pdf',
          sourceMime: 'application/pdf',
          pageCount: 2,
          sizeBytes: 26 * 1024 * 1024,
        }),
      ).toThrow();
    });
  });

  describe('createSubmissionSchema', () => {
    it('requires valid templateId and childId UUIDs', () => {
      const parsed = createSubmissionSchema.parse({
        templateId: VALID_UUID,
        childId: VALID_UUID,
        title: 'PEI Lucas',
      });
      expect(parsed.title).toBe('PEI Lucas');

      expect(() =>
        createSubmissionSchema.parse({ templateId: 'bad', childId: VALID_UUID }),
      ).toThrow();
    });
  });

  describe('updateSubmissionSchema', () => {
    it('accepts partial answers, prefill verification, and layout nudge overrides', () => {
      const parsed = updateSubmissionSchema.parse({
        answersJson: {
          fld_1: 'Lucas Silva',
          fld_2: ['som', 'luz'],
          fld_3: true,
          fld_4: 4,
          fld_5: null,
        },
        prefillMetaJson: {
          fld_1: {
            prefillKey: 'child.name',
            sourceLabel: 'Perfil da criança',
            verified: true,
          },
        },
        layoutOverridesJson: {
          fld_1: { dx: 0.02, dy: -0.01, fontScale: 1.1, page: 1 },
        },
        currentStep: 2,
        status: 'draft',
      });

      expect(parsed.currentStep).toBe(2);
      expect(parsed.layoutOverridesJson?.fld_1?.dx).toBe(0.02);
    });

    it('rejects out-of-range layout overrides', () => {
      expect(() =>
        updateSubmissionSchema.parse({
          layoutOverridesJson: {
            fld_1: { dx: 2.5 },
          },
        }),
      ).toThrow();
    });
  });

  describe('listSubmissionFiltersSchema', () => {
    it('validates optional childId, templateId, and status', () => {
      const parsed = listSubmissionFiltersSchema.parse({
        childId: VALID_UUID,
        status: 'completed',
      });
      expect(parsed.status).toBe('completed');
    });
  });
});
