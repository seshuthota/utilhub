import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const showToast = vi.fn();
vi.mock('@/components/Toast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/components/common/CodeMirrorEditor', () => ({ default: () => null }));

import JarDecompilerTool from '@/app/tools/jar-decompiler/page';

describe('JAR Decompiler page', () => {
    it('shows the drop zone, local badge and a disabled download', () => {
        render(<JarDecompilerTool />);
        expect(screen.getByText('Runs locally')).toBeInTheDocument();
        expect(screen.getByText(/Drop a .jar here/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Download sources/ })).toBeDisabled();
    });

    it('rejects unsupported files without starting a worker', () => {
        render(<JarDecompilerTool />);
        const input = screen.getByTestId('jar-input');
        fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt')] } });
        expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/\.jar/), 'error');
    });
});
